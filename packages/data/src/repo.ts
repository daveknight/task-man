import { HOME_VIEW_ID, HOUSEHOLD_TAG_NAME, MAIN_VIEW_ID, OCCURRENCE_ALREADY_RECORDED, activeOccurrences, assertValid, householdTag, isHouseholdTag, localDate, onPersonalBoard, orderTaskTags, planNewTask, planPass, shouldPass, sortSubtasks, sortTags, taskPatch, withUnclaimedRepeatExpires, type ActivityRecord, type ChangePlan, type HouseholdMember, type HouseholdViewer, type ISODate, type OccurrencePlan, type OccurrenceRecord, type PositionWrite, type Subtask, type SubtaskChange, type Tag, type TagChange, type TagLink, type Task, type TaskTagChange, type UndoPlan } from '@app/core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { drainFileDeletions } from './attachments.ts';
import {
  ACTIVITY_COLUMNS,
  activityFromRow,
  COMPLETION_COLUMNS,
  completionFromRow,
  patchToRow,
  rowForInsert,
  subtaskFromRow,
  subtaskRow,
  SUBTASK_COLUMNS,
  TAG_COLUMNS,
  tagFromRow,
  TASK_COLUMNS,
  TASK_TAG_COLUMNS,
  taskFromRow,
  taskTagRows,
  type ActivityRow,
  type CompletionRow,
  type SubtaskRow,
  type TagRow,
  type TaskRow,
  type TaskTagRow,
} from './rows.ts';

/**
 * Every query filters by user_id. The web app's client is signed in, so row-level security would
 * scope it anyway; the CLI uses the service key, which bypasses RLS, so the filter is what scopes it.
 */
export interface Scope {
  db: SupabaseClient;
  userId: string;
}

export interface Snapshot {
  tasks: Task[];
  /** Sort keys for the main board, by task id. */
  positions: Map<string, string>;
  /** Sort keys for Home todos, by task id. Each person keeps their own order. */
  homePositions: Map<string, string>;
  /** Every tag, in name order, including ones no task has. */
  tags: Tag[];
  /** Completions and skips, oldest first, so the last one for a task is the one undo restores. */
  completions: OccurrenceRecord[];
  /** Field changes, in the order they were recorded. Completions are not copied here. */
  activities: ActivityRecord[];
  household: HouseholdViewer;
}

interface PeopleRow {
  id: string;
  household_id: string;
  user_id: string | null;
  display_name: string;
}

export async function loadHousehold({ db, userId }: Scope): Promise<HouseholdViewer> {
  const { data, error } = await db.rpc('household_people', { p_user: userId });
  fail('load household', error);
  const members: HouseholdMember[] = ((data ?? []) as PeopleRow[]).map((row) => ({
    id: row.id,
    householdId: row.household_id,
    userId: row.user_id,
    displayName: row.display_name,
  }));
  const me = members.find((member) => member.userId === userId);
  return { userId, memberId: me?.id ?? null, householdId: me?.householdId ?? members[0]?.householdId ?? null, members };
}

function taskVisible(task: TaskRow, userId: string, householdId: string | null): boolean {
  return task.user_id === userId || (!!householdId && task.household_id === householdId);
}

function withHouseholdTag(task: Task): Task {
  if (!task.householdId) return { ...task, tags: (task.tags ?? []).filter((tag) => tag.name !== HOUSEHOLD_TAG_NAME) };
  const tag = householdTag(task.householdId);
  const tags = task.tags ?? [];
  return { ...task, tags: tags.some((item) => item.id === tag.id) ? tags : [tag, ...tags] };
}

function fail(what: string, error: { message: string } | null): void {
  if (error) throw new Error(`${what}: ${error.message}`);
}

/** PostgREST returns at most 1000 rows a request, so every list is read a page at a time. */
export const PAGE = 1000;

/** Reads every matching row. A failed page throws, so a truncated board or backup is never returned as complete. */
export async function selectAllPages<T>(
  what: string,
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    fail(what, error);
    const chunk = data ?? [];
    rows.push(...chunk);
    if (chunk.length < PAGE) break;
  }
  return rows;
}

async function selectSubtasks({ db }: Scope, taskIds?: readonly string[]): Promise<SubtaskRow[]> {
  const rows: SubtaskRow[] = [];
  if (taskIds && taskIds.length === 0) return rows;
  // A filter on task ids goes in the URL, so a long list is asked for in chunks.
  const chunks = taskIds ? Array.from({ length: Math.ceil(taskIds.length / 100) }, (_, i) => taskIds.slice(i * 100, i * 100 + 100)) : [undefined];
  for (const ids of chunks) {
    for (let from = 0; ; from += PAGE) {
      let query = db.from('subtasks').select(SUBTASK_COLUMNS);
      if (ids) query = query.in('task_id', ids);
      const { data, error } = await query.order('id').range(from, from + PAGE - 1).returns<SubtaskRow[]>();
      fail('select subtasks', error);
      rows.push(...(data ?? []));
      if ((data?.length ?? 0) < PAGE) break;
    }
  }
  return rows;
}

/** Attaches each task's subtasks, in order. A task with none gets an empty list. */
function withSubtasks(tasks: Task[], rows: readonly SubtaskRow[]): Task[] {
  const byTask = new Map<string, Subtask[]>();
  for (const row of rows) {
    const list = byTask.get(row.task_id) ?? [];
    list.push(subtaskFromRow(row));
    byTask.set(row.task_id, list);
  }
  return tasks.map((t) => ({ ...t, subtasks: sortSubtasks(byTask.get(t.id)) }));
}

async function selectTags({ db, userId }: Scope): Promise<Tag[]> {
  const rows = await selectAllPages('select tags', (from, to) =>
    db.from('tags').select(TAG_COLUMNS).eq('user_id', userId).order('name').order('id').range(from, to).returns<TagRow[]>(),
  );
  return sortTags(rows.map(tagFromRow));
}

async function selectTaskTags({ db, userId }: Scope, taskIds?: readonly string[]): Promise<Pick<TaskTagRow, 'task_id' | 'tag_id' | 'created_at'>[]> {
  const rows: Pick<TaskTagRow, 'task_id' | 'tag_id' | 'created_at'>[] = [];
  const chunks = taskIds ? Array.from({ length: Math.ceil(taskIds.length / 100) }, (_, i) => taskIds.slice(i * 100, i * 100 + 100)) : [undefined];
  for (const ids of chunks) {
    for (let from = 0; ; from += PAGE) {
      let query = db.from('task_tags').select(TASK_TAG_COLUMNS).eq('user_id', userId);
      if (ids) query = query.in('task_id', ids);
      const { data, error } = await query.order('task_id').order('tag_id').range(from, from + PAGE - 1).returns<Pick<TaskTagRow, 'task_id' | 'tag_id' | 'created_at'>[]>();
      fail('select task tags', error);
      rows.push(...(data ?? []));
      if ((data?.length ?? 0) < PAGE) break;
    }
  }
  return rows;
}

/** Attaches each task's tags, in the order they were added. A task with none gets an empty list. */
function withTags(tasks: Task[], links: readonly Pick<TaskTagRow, 'task_id' | 'tag_id' | 'created_at'>[], catalog: readonly Tag[]): Task[] {
  const byId = new Map(catalog.map((t) => [t.id, t]));
  const byTask = new Map<string, TagLink[]>();
  for (const link of links) {
    const tag = byId.get(link.tag_id);
    if (!tag) continue;
    const list = byTask.get(link.task_id) ?? [];
    list.push({ tag, attachedAt: link.created_at ?? '' });
    byTask.set(link.task_id, list);
  }
  return tasks.map((t) => ({ ...t, tags: orderTaskTags(byTask.get(t.id) ?? []) }));
}

async function selectActivities({ db }: Scope, taskIds: readonly string[]): Promise<ActivityRow[]> {
  const rows: ActivityRow[] = [];
  if (taskIds.length === 0) return rows;
  const chunks = Array.from({ length: Math.ceil(taskIds.length / 100) }, (_, i) => taskIds.slice(i * 100, i * 100 + 100));
  for (const ids of chunks) {
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await db
        .from('task_activities')
        .select(ACTIVITY_COLUMNS)
        .in('task_id', ids)
        .order('at')
        .order('seq')
        .order('id')
        .range(from, from + PAGE - 1)
        .returns<ActivityRow[]>();
      fail('select activities', error);
      rows.push(...(data ?? []));
      if ((data?.length ?? 0) < PAGE) break;
    }
  }
  return rows;
}

/** Marks the next task or subtask write as the follow-up of a completion, skip or undo, so it is not copied beside the occurrence. */
async function noteOccurrenceFollowup({ db, userId }: Scope, taskId: string): Promise<void> {
  fail('note occurrence follow-up', (await db.rpc('note_occurrence_followup', { p_task_id: taskId, p_user_id: userId })).error);
}

async function clearOccurrenceFollowup({ db, userId }: Scope, taskId: string): Promise<void> {
  fail('clear occurrence follow-up', (await db.rpc('clear_occurrence_followup', { p_task_id: taskId, p_user_id: userId })).error);
}

async function selectCompletions({ db }: Scope, taskIds: readonly string[]): Promise<CompletionRow[]> {
  const rows: CompletionRow[] = [];
  if (taskIds.length === 0) return rows;
  const chunks = Array.from({ length: Math.ceil(taskIds.length / 100) }, (_, i) => taskIds.slice(i * 100, i * 100 + 100));
  for (const ids of chunks) {
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await db
        .from('task_completions')
        .select(COMPLETION_COLUMNS)
        .in('task_id', ids)
        .order('created_at')
        .order('id')
        .range(from, from + PAGE - 1)
        .returns<CompletionRow[]>();
      fail('select completions', error);
      rows.push(...(data ?? []));
      if ((data?.length ?? 0) < PAGE) break;
    }
  }
  return rows;
}

export async function loadSnapshot(scope: Scope): Promise<Snapshot> {
  const { db, userId } = scope;
  const household = await loadHousehold(scope);
  const [tasks, positions, homePositions, tags] = await Promise.all([
    selectAllPages('select tasks', (from, to) => db.from('tasks').select(TASK_COLUMNS).order('id').range(from, to).returns<TaskRow[]>()),
    selectAllPages('select positions', (from, to) =>
      db.from('task_positions').select('task_id,sort_key').eq('user_id', userId).eq('view_id', MAIN_VIEW_ID).order('task_id').range(from, to).returns<{ task_id: string; sort_key: string }[]>(),
    ),
    selectAllPages('select home positions', (from, to) =>
      db.from('task_positions').select('task_id,sort_key').eq('user_id', userId).eq('view_id', HOME_VIEW_ID).order('task_id').range(from, to).returns<{ task_id: string; sort_key: string }[]>(),
    ),
    selectTags(scope),
  ]);
  const visible = tasks.filter((row) => taskVisible(row, userId, household.householdId));
  const ids = visible.map((row) => row.id);
  const catalog = household.householdId ? sortTags([...tags, householdTag(household.householdId)]) : tags;
  const [subtasks, links, completions, activities] = await Promise.all([
    selectSubtasks(scope, ids),
    selectTaskTags(scope, ids),
    selectCompletions(scope, ids),
    selectActivities(scope, ids),
  ]);
  return {
    tasks: withTags(withSubtasks(visible.map(taskFromRow), subtasks), links, catalog).map(withHouseholdTag),
    positions: new Map(positions.map((p) => [p.task_id, p.sort_key])),
    homePositions: new Map(homePositions.map((p) => [p.task_id, p.sort_key])),
    tags: catalog,
    completions: completions.map(completionFromRow),
    activities: activities.map(activityFromRow),
    household,
  };
}

/** Records one completion or skip, then advances the task (or completes it, when the repeat ends). A retry after a later failure finishes the same write. */
export async function writeOccurrence(scope: Scope, before: Task, plan: OccurrencePlan): Promise<void> {
  assertValid(plan.task);
  const { db, userId } = scope;
  const record = plan.record;
  const inserted = await db.from('task_completions').insert({
    id: record.id,
    user_id: userId,
    task_id: record.taskId,
    occurrence_due: record.occurrenceDue,
    kind: record.kind,
    completed_on: record.completedOn,
    completed_at: record.completedAt,
    snapshot: record.snapshot,
  });
  if (inserted.error?.code === '23505') {
    // The completion row is already stored. Finish advancing the task so a retry is not stuck on the unique key.
    const existing = await db
      .from('task_completions')
      .select('id')
      .eq('task_id', record.taskId)
      .eq('occurrence_due', record.occurrenceDue)
      .is('undone_at', null)
      .maybeSingle();
    fail('record occurrence', existing.error);
    if (!existing.data) throw new Error(OCCURRENCE_ALREADY_RECORDED);
  } else {
    fail('record occurrence', inserted.error);
  }
  const patch = taskPatch(before, plan.task);
  if (Object.keys(patch).length > 0) await noteOccurrenceFollowup(scope, before.id);
  try {
    await writeChange(scope, before.id, { patch, positions: [], clearPosition: plan.clearPosition });
  } catch (error) {
    if (Object.keys(patch).length > 0) await clearOccurrenceFollowup(scope, before.id);
    throw error;
  }
  for (const id of plan.resetSubtaskIds) {
    await noteOccurrenceFollowup(scope, before.id);
    try {
      await writeSubtaskChange(scope, before.id, { kind: 'edit', id, patch: { done: false } });
    } catch (error) {
      await clearOccurrenceFollowup(scope, before.id);
      throw error;
    }
  }
}

/**
 * Drain queued files, apply due passes, then read. A failed pass write is not ignored, so a
 * caller never paints a task that should already have left the board.
 */
export async function loadBoardData(
  scope: Scope,
  today: ISODate,
  online: boolean,
  deps: {
    drainFileDeletions: typeof drainFileDeletions;
    applyDuePasses: (scope: Scope, today: ISODate) => Promise<number>;
    loadSnapshot: typeof loadSnapshot;
  } = { drainFileDeletions, applyDuePasses, loadSnapshot },
): Promise<Snapshot> {
  if (online) {
    await deps.drainFileDeletions(scope).catch(() => {});
    await deps.applyDuePasses(scope, today);
  }
  return deps.loadSnapshot(scope);
}

/**
 * Writes every pass that is due on `today`. Repeating tasks can pass more than once when several
 * due days have gone by. There is no background job: the board, the CLI and MCP apply this when
 * they load a day.
 */
export async function applyDuePasses(scope: Scope, today: ISODate, now: string = new Date().toISOString()): Promise<number> {
  let written = 0;
  for (let step = 0; step < 10000; step++) {
    const snapshot = await loadSnapshot(scope);
    const task = snapshot.tasks.find((row) => shouldPass(row, today));
    if (!task) return written;
    const prior = snapshot.completions.filter((record) => record.taskId === task.id);
    const plan = planPass({
      id: crypto.randomUUID(),
      task,
      today,
      now,
      historyCount: activeOccurrences(prior).length,
      sortKey: snapshot.positions.get(task.id) ?? null,
      homeSortKey: snapshot.homePositions.get(task.id) ?? null,
      prior,
    });
    await writeOccurrence(scope, task, plan);
    written += 1;
  }
  throw new Error('Too many passes to apply');
}

/** Puts the task, its subtasks and its position back, then drops or marks the completion. Restore runs first so a failed restore can still be undone. */
export async function writeUndoOccurrence(scope: Scope, current: Task, plan: UndoPlan, now: string = new Date().toISOString(), viewId: string = MAIN_VIEW_ID): Promise<void> {
  assertValid(plan.task);
  const { db } = scope;
  const patch = taskPatch(current, plan.task);
  if (Object.keys(patch).length > 0) await noteOccurrenceFollowup(scope, plan.task.id);
  try {
    await writeChange(
      scope,
      plan.task.id,
      {
        patch,
        positions: plan.sortKey ? [{ taskId: plan.task.id, sortKey: plan.sortKey }] : [],
        clearPosition: plan.sortKey == null,
      },
      viewId,
    );
  } catch (error) {
    if (Object.keys(patch).length > 0) await clearOccurrenceFollowup(scope, plan.task.id);
    throw error;
  }
  for (const edit of plan.subtaskDone) {
    await noteOccurrenceFollowup(scope, plan.task.id);
    try {
      await writeSubtaskChange(scope, plan.task.id, { kind: 'edit', id: edit.id, patch: { done: edit.done } });
    } catch (error) {
      await clearOccurrenceFollowup(scope, plan.task.id);
      throw error;
    }
  }
  if (plan.markUndone) {
    fail('undo pass', (await db.from('task_completions').update({ undone_at: now }).eq('id', plan.completionId)).error);
  } else {
    fail('undo occurrence', (await db.from('task_completions').delete().eq('id', plan.completionId)).error);
  }
}

export async function writePositions({ db, userId }: Scope, writes: readonly PositionWrite[], viewId: string = MAIN_VIEW_ID): Promise<void> {
  if (writes.length === 0) return;
  const { error } = await db
    .from('task_positions')
    .upsert(writes.map((w) => ({ user_id: userId, view_id: viewId, task_id: w.taskId, sort_key: w.sortKey })), { onConflict: 'user_id,view_id,task_id' });
  fail('write positions', error);
}

async function clearPositions({ db, userId }: Scope, taskId: string, viewId?: string): Promise<void> {
  let query = db.from('task_positions').delete().eq('user_id', userId).eq('task_id', taskId);
  if (viewId) query = query.eq('view_id', viewId);
  fail('clear position', (await query).error);
}

/** Writes a planned change: only the changed fields, then the position rows. */
export async function writeChange(scope: Scope, taskId: string, plan: ChangePlan, viewId: string = MAIN_VIEW_ID): Promise<void> {
  const { db } = scope;
  if (Object.keys(plan.patch).length > 0) {
    const { error } = await db.from('tasks').update(patchToRow(plan.patch)).eq('id', taskId);
    fail('update task', error);
  }
  if (plan.clearPosition) await clearPositions(scope, taskId);
  await writePositions(scope, plan.positions, viewId);
}

export async function insertTask(scope: Scope, task: Task, positions: readonly PositionWrite[]): Promise<Task> {
  const household = await loadHousehold(scope);
  const shared = !!task.householdId || (task.tags ?? []).some((tag) => isHouseholdTag(tag, household.householdId));
  const prepared = shared && household.householdId ? withUnclaimedRepeatExpires({ ...task, householdId: household.householdId, assigneeId: task.assigneeId ?? null }) : task;
  const row = { ...prepared, ownerId: scope.userId, householdId: shared ? household.householdId : null, assigneeId: shared ? (prepared.assigneeId ?? null) : null };
  const { data, error } = await scope.db.from('tasks').insert(rowForInsert(row, scope.userId)).select(TASK_COLUMNS).single<TaskRow>();
  fail('insert task', error);
  await writePositions(scope, positions);
  if (shared) await writePositions(scope, positions, HOME_VIEW_ID);
  const subtasks = prepared.subtasks ?? [];
  if (subtasks.length > 0) {
    const { error: subtaskError } = await scope.db.from('subtasks').insert(subtasks.map((s) => subtaskRow(s, task.id, scope.userId)));
    fail('insert subtasks', subtaskError);
  }
  const tags = (prepared.tags ?? []).filter((tag) => !isHouseholdTag(tag, prepared.householdId ?? data!.household_id));
  if (tags.length > 0) {
    const { error: tagError } = await scope.db.from('task_tags').insert(taskTagRows(tags, task.id, scope.userId));
    fail('insert task tags', tagError);
  }
  return withHouseholdTag({ ...taskFromRow(data!), subtasks: sortSubtasks(subtasks), tags });
}

/** One write to the tag list: create, rename or delete. Deleting also removes the tag from every task (the links cascade). */
export async function writeTagChange({ db, userId }: Scope, change: TagChange): Promise<void> {
  const table = () => db.from('tags');
  switch (change.kind) {
    case 'create':
      fail('create tag', (await table().insert({ id: change.tag.id, user_id: userId, name: change.tag.name })).error);
      return;
    case 'rename':
      fail('rename tag', (await table().update({ name: change.name }).eq('user_id', userId).eq('id', change.id)).error);
      return;
    case 'delete':
      fail('delete tag', (await table().delete().eq('user_id', userId).eq('id', change.id)).error);
      return;
  }
}

/** One tag on or off a task: a single link row, so edits on two devices both survive. Adding a tag already there does nothing. */
export async function writeTaskTagChange(scope: Scope, taskId: string, change: TaskTagChange): Promise<void> {
  const { db, userId } = scope;
  const household = await loadHousehold(scope);
  const householdId = household.householdId;
  if (change.kind === 'attach' && isHouseholdTag(change.tag, householdId)) {
    const current = await db.from('tasks').select(TASK_COLUMNS).eq('id', taskId).maybeSingle<TaskRow>();
    fail('read task', current.error);
    const shared = current.data ? withUnclaimedRepeatExpires({ ...taskFromRow(current.data), householdId }) : null;
    fail(
      'share task',
      (await db.from('tasks').update({ household_id: householdId, expires_after_due: !!shared?.expiresAfterDue && !!shared.dueDate }).eq('id', taskId)).error,
    );
    return;
  }
  if (change.kind === 'detach' && householdId && change.tagId === householdId) {
    fail('unshare task', (await db.from('tasks').update({ household_id: null, assignee_id: null }).eq('id', taskId)).error);
    return;
  }
  if (change.kind === 'attach') {
    const link = { user_id: userId, task_id: taskId, tag_id: change.tag.id };
    fail('add tag', (await db.from('task_tags').upsert(link, { onConflict: 'user_id,task_id,tag_id', ignoreDuplicates: true })).error);
    return;
  }
  fail('remove tag', (await db.from('task_tags').delete().eq('user_id', userId).eq('task_id', taskId).eq('tag_id', change.tagId)).error);
}

export async function writeAssignee(scope: Scope, taskId: string, assigneeId: string | null, today: ISODate = localDate()): Promise<void> {
  const household = await loadHousehold(scope);
  if (!household.householdId) throw new Error('No household');
  const current = await scope.db.from('tasks').select(TASK_COLUMNS).eq('id', taskId).maybeSingle<TaskRow>();
  fail('read task', current.error);
  // No assignee on a personal task leaves it personal. Unclaiming a shared task keeps it shared.
  if (assigneeId == null && !current.data?.household_id) return;
  const next = current.data
    ? withUnclaimedRepeatExpires({ ...taskFromRow(current.data), householdId: household.householdId, assigneeId })
    : null;
  fail(
    'assign task',
    (await scope.db
      .from('tasks')
      .update({
        household_id: household.householdId,
        assignee_id: assigneeId,
        expires_after_due: !!next?.expiresAfterDue && !!next.dueDate,
      })
      .eq('id', taskId)).error,
  );
  // Take puts the task on this person's board. Give them a main-board place if they do not already have one.
  if (assigneeId && assigneeId === household.memberId) await placeTakenTask(scope, taskId, today);
}

async function placeTakenTask(scope: Scope, taskId: string, today: ISODate): Promise<void> {
  const snapshot = await loadSnapshot(scope);
  if (snapshot.positions.has(taskId)) return;
  const task = snapshot.tasks.find((row) => row.id === taskId);
  if (!task) return;
  const peers = snapshot.tasks.filter((row) => onPersonalBoard(row, snapshot.household));
  await writePositions(scope, planNewTask(peers, snapshot.positions, task, today), MAIN_VIEW_ID);
}

export async function addKid(scope: Scope, name: string): Promise<HouseholdMember> {
  const household = await loadHousehold(scope);
  if (!household.householdId) throw new Error('No household');
  const trimmed = name.trim();
  if (!trimmed) throw new Error('Name is required');
  const { data, error } = await scope.db
    .from('household_members')
    .insert({ household_id: household.householdId, display_name: trimmed })
    .select('id,household_id,user_id,display_name')
    .single<{ id: string; household_id: string; user_id: string | null; display_name: string }>();
  fail('add kid', error);
  return { id: data!.id, householdId: data!.household_id, userId: data!.user_id, displayName: data!.display_name };
}

/** One subtask write: a single row, so edits to different subtasks on two devices both survive. */
export async function writeSubtaskChange({ db, userId }: Scope, taskId: string, change: SubtaskChange): Promise<void> {
  const table = () => db.from('subtasks');
  switch (change.kind) {
    case 'add':
      fail('add subtask', (await table().insert(subtaskRow(change.subtask, taskId, userId))).error);
      return;
    case 'edit':
      fail('edit subtask', (await table().update(change.patch).eq('task_id', taskId).eq('id', change.id)).error);
      return;
    case 'move':
      fail('move subtask', (await table().update({ sort_key: change.sortKey }).eq('task_id', taskId).eq('id', change.id)).error);
      return;
    case 'remove':
      fail('remove subtask', (await table().delete().eq('task_id', taskId).eq('id', change.id)).error);
      return;
  }
}

/** Delete forever: removes the row (and its files). The database writes a tombstone and queues the objects. */
export async function deleteForever(scope: Scope, taskId: string): Promise<void> {
  const { db, userId } = scope;
  const { error } = await db.from('tasks').delete().eq('id', taskId);
  fail('delete task', error);
  await drainFileDeletions(scope);
}

export interface SearchOptions {
  completed?: boolean;
  flagged?: boolean;
  /** Only tasks that have every one of these tags. */
  tagIds?: readonly string[];
}

/** Title, description and tag-name search (full-text plus partial words), optionally narrowed to tasks with every selected tag. Never includes Trash. */
export async function searchTasks(scope: Scope, query: string, options: SearchOptions = {}): Promise<Task[]> {
  const { db, userId } = scope;
  const { data, error } = await db
    .rpc('search_tasks', { query, include_completed: options.completed ?? false, flagged_only: options.flagged ?? false, tag_ids: [...(options.tagIds ?? [])] });
  fail('search', error);
  const household = await loadHousehold(scope);
  const visible = ((data ?? []) as TaskRow[]).filter((row) => taskVisible(row, userId, household.householdId));
  const tasks = visible.map(taskFromRow);
  if (tasks.length === 0) return tasks;
  const ids = tasks.map((t) => t.id);
  const [subtasks, links, tags] = await Promise.all([selectSubtasks(scope, ids), selectTaskTags(scope, ids), selectTags(scope)]);
  const catalog = household.householdId ? sortTags([...tags, householdTag(household.householdId)]) : tags;
  return withTags(withSubtasks(tasks, subtasks), links, catalog).map(withHouseholdTag);
}

/**
 * The same tasks as the daily job, for one user, plus the files those tasks held.
 * The daily job only queues the objects (Storage refuses a SQL delete); this also
 * removes them. Needs the service key for `purge_trash`.
 */
export async function purgeTrash(scope: Scope, today: ISODate): Promise<string[]> {
  const { db, userId } = scope;
  const { data, error } = await db.rpc('purge_trash', { today, only_user: userId });
  fail('purge trash', error);
  await drainFileDeletions(scope);
  return (data ?? []) as string[];
}
