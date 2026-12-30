import { COMPLETION_COLUMNS, SUBTASK_COLUMNS, TAG_COLUMNS, TASK_COLUMNS, TASK_TAG_COLUMNS, loadHousehold, selectAllPages, type CompletionRow, type Scope, type SubtaskRow, type TagRow, type TaskRow, type TaskTagRow } from '@app/data';
import { validateTask, type RepeatRule } from '@app/core';
import { reset } from './commands.ts';

export type BackupTask = Omit<TaskRow, 'user_id'>;
export type BackupSubtask = Pick<SubtaskRow, 'id' | 'task_id' | 'title' | 'done' | 'sort_key'>;
export type BackupTag = Pick<TagRow, 'id' | 'name'>;
export type BackupTaskTag = Required<Pick<TaskTagRow, 'task_id' | 'tag_id' | 'created_at'>>;

export interface Backup {
  version: 2;
  exportedAt: string;
  tasks: BackupTask[];
  positions: { view_id: string; task_id: string; sort_key: string }[];
  /** Added with subtasks. A backup from before them has none, and imports without any. */
  subtasks?: BackupSubtask[];
  /** Added with tags. A backup from before them has none, and imports without any. `task_tags` keeps each link's time, which is the order of a task's chips. */
  tags?: BackupTag[];
  task_tags?: BackupTaskTag[];
  /** Added with repeats. A backup from before them has none, and imports without any. */
  completions?: BackupCompletion[];
}

export type BackupCompletion = Omit<CompletionRow, 'created_at'>;

/** Version 1 had no `hide_until`: a Waiting task's start date was its hide-until date. */
export interface BackupV1 extends Omit<Backup, 'version' | 'tasks'> {
  version: 1;
  tasks: Omit<BackupTask, 'hide_until'>[];
}

/** Maps a version 1 task the way the hide_until migration does. */
export function upgradeV1Task(row: Omit<BackupTask, 'hide_until'>): BackupTask {
  if (row.status === 'waiting') return { ...row, hide_until: row.start_date, start_date: null };
  if (row.status === 'in_progress') return { ...row, hide_until: null, start_date: null };
  return { ...row, hide_until: null };
}

export function upgradeBackup(backup: Backup | BackupV1): Backup {
  if (backup.version === 2) return backup;
  if (backup.version !== 1) throw new Error(`Unknown backup version ${String((backup as { version: unknown }).version)}`);
  return { ...backup, version: 2, tasks: backup.tasks.map(upgradeV1Task) };
}

/** Everything the signed-in person can see: their tasks, household tasks owned by anyone, positions, subtasks, tags and completion history. */
export async function exportAll(scope: Scope): Promise<Backup> {
  const { db, userId } = scope;
  const household = await loadHousehold(scope);
  const visible = (row: TaskRow) => row.user_id === userId || (!!household.householdId && row.household_id === household.householdId);
  const tasks = (
    await selectAllPages('export tasks', (from, to) =>
      db.from('tasks').select(TASK_COLUMNS).order('created_at').order('id').range(from, to).returns<TaskRow[]>(),
    )
  ).filter(visible);
  const taskIds = new Set(tasks.map((task) => task.id));
  const positions = await selectAllPages('export positions', (from, to) =>
    db.from('task_positions').select('view_id,task_id,sort_key').eq('user_id', userId).order('view_id').order('task_id').range(from, to).returns<Backup['positions']>(),
  );
  const subtasks = (
    await selectAllPages('export subtasks', (from, to) =>
      db.from('subtasks').select(SUBTASK_COLUMNS).order('task_id').order('sort_key').order('id').range(from, to).returns<SubtaskRow[]>(),
    )
  ).filter((row) => taskIds.has(row.task_id));
  const tags = await selectAllPages('export tags', (from, to) =>
    db.from('tags').select(TAG_COLUMNS).eq('user_id', userId).order('name').order('id').range(from, to).returns<TagRow[]>(),
  );
  const links = await selectAllPages('export task tags', (from, to) =>
    db.from('task_tags').select(TASK_TAG_COLUMNS).eq('user_id', userId).order('task_id').order('tag_id').range(from, to).returns<BackupTaskTag[]>(),
  );
  const completions = (
    await selectAllPages('export completions', (from, to) =>
      db.from('task_completions').select(COMPLETION_COLUMNS).order('created_at').order('id').range(from, to).returns<CompletionRow[]>(),
    )
  ).filter((row) => taskIds.has(row.task_id));
  return {
    version: 2,
    exportedAt: new Date().toISOString(),
    tasks: tasks.map(({ user_id: _, updated_at: __, ...row }) => row),
    positions,
    subtasks: subtasks.map(({ id, task_id, title, done, sort_key }) => ({ id, task_id, title, done, sort_key })),
    tags: tags.map(({ id, name }) => ({ id, name })),
    task_tags: links,
    completions: completions.map(({ created_at: _, ...row }) => row),
  };
}

/** Loads a version 2 backup, or a version 1 one mapped like the migration, for the user. Ids are kept, so it fails if they already exist unless `replace` wipes first. */
export async function importAll(scope: Scope, loaded: Backup | BackupV1, replace: boolean): Promise<{ tasks: number; positions: number; subtasks: number; tags: number; completions: number }> {
  const backup = upgradeBackup(loaded);
  for (const row of backup.tasks) {
    const issues = validateTask({
      title: row.title,
      status: row.status,
      startDate: row.start_date,
      hideUntil: row.hide_until,
      dueDate: row.due_date,
      completedAt: row.completed_at,
      completedOn: row.completed_on,
      deletedAt: row.deleted_at,
      deletedOn: row.deleted_on,
      repeat: row.repeat as RepeatRule | null,
    });
    if (issues.length) throw new Error(`Task ${row.id}: ${issues.map((i) => i.message).join('; ')}`);
  }
  if (replace) await reset(scope.db, scope.userId);
  const { db, userId } = scope;
  if (backup.tasks.length) {
    const { error } = await db.from('tasks').insert(backup.tasks.map((t) => ({ ...t, user_id: userId })));
    if (error) throw new Error(`import tasks: ${error.message}${replace ? '' : ' (pass --reset to replace existing data)'}`);
  }
  if (backup.positions.length) {
    const { error } = await db.from('task_positions').insert(backup.positions.map((p) => ({ ...p, user_id: userId })));
    if (error) throw new Error(`import positions: ${error.message}`);
  }
  const subtasks = backup.subtasks ?? [];
  if (subtasks.length) {
    const { error } = await db.from('subtasks').insert(subtasks.map((s) => ({ ...s, user_id: userId })));
    if (error) throw new Error(`import subtasks: ${error.message}`);
  }
  const tags = backup.tags ?? [];
  if (tags.length) {
    const { error } = await db.from('tags').insert(tags.map((t) => ({ ...t, user_id: userId })));
    if (error) throw new Error(`import tags: ${error.message}`);
  }
  const links = backup.task_tags ?? [];
  if (links.length) {
    const { error } = await db.from('task_tags').insert(links.map((l) => ({ ...l, user_id: userId })));
    if (error) throw new Error(`import task tags: ${error.message}`);
  }
  const completions = backup.completions ?? [];
  if (completions.length) {
    const { error } = await db.from('task_completions').insert(completions.map((c) => ({ ...c, user_id: userId })));
    if (error) throw new Error(`import completions: ${error.message}`);
  }
  return { tasks: backup.tasks.length, positions: backup.positions.length, subtasks: subtasks.length, tags: tags.length, completions: completions.length };
}
