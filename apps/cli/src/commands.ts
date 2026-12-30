import { readFileSync } from 'node:fs';
import {
  buildBoard,
  buildCompletedLog,
  MAIN_VIEW_ID,
  onCompletedLog,
  onHomeTodos,
  onPersonalBoard,
  onPersonalTrash,
  placementFor,
  subtaskCount,
  type Board,
  type CompletedLog,
  type ISODate,
  type SubtaskCount,
  type Task,
} from '@app/core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { check } from './db.ts';
import { applyDuePasses, drainFileDeletions, loadSnapshot } from '@app/data';
import { planSeed, type SeedFile } from './seed-plan.ts';

export interface ResetResult {
  tasks: number;
  tags: number;
  tombstones: number;
}

/** Wipes every row the user owns, plus household tasks any member owns. Positions, subtasks, tags links, completions and files cascade from tasks. Personal tasks of other members stay. */
export async function reset(db: SupabaseClient, userId: string): Promise<ResetResult> {
  const membership = await db.from('household_members').select('household_id').eq('user_id', userId).maybeSingle();
  if (membership.error) throw new Error(`read household: ${membership.error.message}`);
  const householdId = membership.data?.household_id as string | undefined;
  let removed = 0;
  if (householdId) {
    const shared = await db.from('tasks').delete({ count: 'exact' }).eq('household_id', householdId);
    if (shared.error) throw new Error(`delete household tasks: ${shared.error.message}`);
    removed += shared.count ?? 0;
  }
  const tasks = await db.from('tasks').delete({ count: 'exact' }).eq('user_id', userId);
  if (tasks.error) throw new Error(`delete tasks: ${tasks.error.message}`);
  removed += tasks.count ?? 0;
  // Task deletes queue the files. Storage only drops the bytes through its API.
  await drainFileDeletions({ db, userId });
  if (householdId) {
    const members = await db.from('household_members').select('user_id').eq('household_id', householdId).not('user_id', 'is', null);
    if (members.error) throw new Error(`read household members: ${members.error.message}`);
    for (const member of members.data ?? []) {
      if (member.user_id && member.user_id !== userId) await drainFileDeletions({ db, userId: member.user_id });
    }
  }
  const tags = await db.from('tags').delete({ count: 'exact' }).eq('user_id', userId);
  if (tags.error) throw new Error(`delete tags: ${tags.error.message}`);
  // Extra kid names added while testing. The seeded Kid stays.
  const kids = await db.from('household_members').delete().is('user_id', null).neq('id', '00000000-0000-4000-8000-0000000000bb');
  if (kids.error) throw new Error(`delete kids: ${kids.error.message}`);
  // Last, because deleting tasks and tags writes tombstones.
  const tombstones = await db.from('tombstones').delete({ count: 'exact' }).eq('user_id', userId);
  if (tombstones.error) throw new Error(`delete tombstones: ${tombstones.error.message}`);
  return { tasks: removed, tags: tags.count ?? 0, tombstones: tombstones.count ?? 0 };
}

export interface SeedResult {
  today: ISODate;
  file: string;
  reset?: ResetResult;
  tasks: number;
  positions: number;
  subtasks: number;
  tags: number;
  skipped: Record<string, number>;
}

export async function seed(
  db: SupabaseClient,
  userId: string,
  options: { file: string; today: ISODate; reset: boolean },
): Promise<SeedResult> {
  const file = JSON.parse(readFileSync(options.file, 'utf8')) as SeedFile;
  const plan = planSeed(file, options.today, { userId });
  const resetResult = options.reset ? await reset(db, userId) : undefined;

  check(await db.from('tasks').insert(plan.tasks), 'insert tasks');
  if (plan.subtasks.length > 0) check(await db.from('subtasks').insert(plan.subtasks), 'insert subtasks');
  if (plan.tags.length > 0) check(await db.from('tags').insert(plan.tags), 'insert tags');
  if (plan.taskTags.length > 0) check(await db.from('task_tags').insert(plan.taskTags), 'insert task tags');
  if (plan.positions.length > 0) {
    check(
      await db
        .from('task_positions')
        .insert(plan.positions.map((p) => ({ ...p, user_id: userId, view_id: MAIN_VIEW_ID }))),
      'insert positions',
    );
  }
  return {
    today: options.today,
    file: options.file,
    ...(resetResult ? { reset: resetResult } : {}),
    tasks: plan.tasks.length,
    positions: plan.positions.length,
    subtasks: plan.subtasks.length,
    tags: plan.tags.length,
    skipped: plan.skipped,
  };
}

export interface BoardTask extends Task {
  placement: string;
  sortKey: string | null;
  hasDescription: boolean;
  overdue: boolean;
  subtaskCount: SubtaskCount;
}

export async function loadBoard(
  db: SupabaseClient,
  userId: string,
  options: { today: ISODate; completed: boolean; trash: boolean },
): Promise<Board<BoardTask>> {
  await applyDuePasses({ db, userId }, options.today);
  const snapshot = await loadSnapshot({ db, userId });
  const visible = snapshot.tasks.filter((task) => (options.trash ? onPersonalTrash(task, snapshot.household) || onPersonalBoard(task, snapshot.household) : onPersonalBoard(task, snapshot.household) || (!!task.completedAt && options.completed && onPersonalTrash(task, snapshot.household))));
  const tasks: BoardTask[] = visible.map((task) => ({
    ...task,
    placement: placementFor(task, options.today),
    sortKey: snapshot.positions.get(task.id) ?? null,
    hasDescription: (task.description ?? '').trim() !== '',
    overdue: !!task.dueDate && task.dueDate < options.today && !task.completedAt,
    subtaskCount: subtaskCount(task.subtasks),
  }));
  return buildBoard(tasks, snapshot.positions, options.today, {
    showCompleted: options.completed,
    showTrash: options.trash,
  });
}

/** Home todos: every household task, grouped and ordered like the app. */
export async function loadHomeTodos(db: SupabaseClient, userId: string, today: ISODate): Promise<Board<BoardTask>> {
  await applyDuePasses({ db, userId }, today);
  const snapshot = await loadSnapshot({ db, userId });
  const visible = snapshot.tasks.filter((task) => onHomeTodos(task));
  const tasks: BoardTask[] = visible.map((task) => ({
    ...task,
    placement: placementFor(task, today),
    sortKey: snapshot.homePositions.get(task.id) ?? null,
    hasDescription: (task.description ?? '').trim() !== '',
    overdue: !!task.dueDate && task.dueDate < today && !task.completedAt,
    subtaskCount: subtaskCount(task.subtasks),
  }));
  return buildBoard(tasks, snapshot.homePositions, today, {});
}

/** The completed log, grouped the same way the app shows it. */
export async function loadCompletedLog(db: SupabaseClient, userId: string, today: ISODate): Promise<CompletedLog> {
  await applyDuePasses({ db, userId }, today);
  const snapshot = await loadSnapshot({ db, userId });
  const visible = snapshot.tasks.filter((task) => onCompletedLog(task, snapshot.household));
  return buildCompletedLog(visible, snapshot.completions, today);
}
