/**
 * Board reads past PostgREST's 1000-row page, occurrence retries, undo restore-first, and
 * refusing to complete a task that is already in Recently deleted.
 */
import { planOccurrence, planUndoOccurrence } from '@app/core';
import { loadSnapshot, writeOccurrence, writeUndoOccurrence } from '@app/data';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exportAll } from '../src/backup.ts';
import { adminClient, devUserId } from '../src/db.ts';
import { addTask, deleteTask, doneTask, type Context } from '../src/tasks.ts';

const MARK = `bs${Date.now().toString(36)}`;
const TODAY = '2026-11-18';
const PAGE = 1000;

const admin = adminClient();
let ctx: Context;
const ids: string[] = [];

beforeAll(async () => {
  ctx = { scope: { db: admin, userId: await devUserId(admin) }, today: TODAY, now: '2026-11-18T19:00:00.000Z' };
});

afterAll(async () => {
  if (ids.length) await admin.from('tasks').delete().in('id', ids);
  await admin.from('tasks').delete().like('title', `${MARK}%`);
});

describe('paging past 1000 rows', () => {
  it('loads and exports every task, including completed and deleted ones', async () => {
    const rows = Array.from({ length: PAGE + 1 }, (_, i) => ({
      user_id: ctx.scope.userId,
      title: `${MARK} page ${String(i).padStart(4, '0')}`,
      completed_at: i === 0 ? '2026-11-18T19:00:00.000Z' : null,
      completed_on: i === 0 ? TODAY : null,
      deleted_at: i === 1 ? '2026-11-18T19:00:00.000Z' : null,
      deleted_on: i === 1 ? TODAY : null,
    }));
    const inserted = await admin.from('tasks').insert(rows).select('id');
    if (inserted.error) throw inserted.error;
    ids.push(...(inserted.data ?? []).map((row) => row.id as string));

    const snapshot = await loadSnapshot(ctx.scope);
    const loaded = snapshot.tasks.filter((task) => task.title.startsWith(`${MARK} page `));
    expect(loaded).toHaveLength(PAGE + 1);
    expect(loaded.some((task) => task.completedAt)).toBe(true);
    expect(loaded.some((task) => task.deletedAt)).toBe(true);

    const backup = await exportAll(ctx.scope);
    expect(backup.tasks.filter((task) => task.title.startsWith(`${MARK} page `))).toHaveLength(PAGE + 1);
  }, 60000);
});

describe('occurrence writes', () => {
  it('finishes advancing the task when the completion row is already stored', async () => {
    const added = await addTask(ctx, `${MARK} retry`, { due: TODAY, repeat: { repeat: 'daily' } });
    ids.push(added.task.id);
    const snapshot = await loadSnapshot(ctx.scope);
    const before = snapshot.tasks.find((task) => task.id === added.task.id)!;
    const plan = planOccurrence({
      id: crypto.randomUUID(),
      task: before,
      kind: 'done',
      on: TODAY,
      now: ctx.now,
      historyCount: 0,
      sortKey: snapshot.positions.get(before.id) ?? null,
    });
    const inserted = await admin.from('task_completions').insert({
      id: plan.record.id,
      user_id: ctx.scope.userId,
      task_id: plan.record.taskId,
      occurrence_due: plan.record.occurrenceDue,
      kind: plan.record.kind,
      completed_on: plan.record.completedOn,
      completed_at: plan.record.completedAt,
      snapshot: plan.record.snapshot,
    });
    if (inserted.error) throw inserted.error;

    await writeOccurrence(ctx.scope, before, plan);
    const after = (await loadSnapshot(ctx.scope)).tasks.find((task) => task.id === before.id)!;
    expect(after.dueDate).toBe('2026-11-19');
    expect(after.completedAt).toBeNull();
  });

  it('keeps the completion row when restoring the task fails, so undo can be retried', async () => {
    const added = await addTask(ctx, `${MARK} undo`, { due: TODAY, repeat: { repeat: 'daily' } });
    ids.push(added.task.id);
    await doneTask(ctx, added.task.id);
    const snapshot = await loadSnapshot(ctx.scope);
    const current = snapshot.tasks.find((task) => task.id === added.task.id)!;
    const record = snapshot.completions.find((row) => row.taskId === current.id)!;
    const plan = planUndoOccurrence(current, record, 0, snapshot.positions.get(current.id) ?? null);

    const failing = {
      ...ctx.scope,
      db: new Proxy(admin, {
        get(target, prop, receiver) {
          if (prop !== 'from') return Reflect.get(target, prop, receiver);
          return (table: string) => {
            const builder = target.from(table);
            if (table !== 'tasks') return builder;
            return new Proxy(builder, {
              get(query, key, queryReceiver) {
                if (key !== 'update') return Reflect.get(query, key, queryReceiver);
                return () => ({
                  eq: () => Promise.resolve({ data: null, error: { message: 'restore failed' } }),
                });
              },
            });
          };
        },
      }),
    };

    await expect(writeUndoOccurrence(failing, current, plan)).rejects.toThrow(/restore failed/);
    const kept = await admin.from('task_completions').select('id').eq('id', record.id).maybeSingle();
    expect(kept.data?.id).toBe(record.id);

    await writeUndoOccurrence(ctx.scope, current, plan);
    const restored = (await loadSnapshot(ctx.scope)).tasks.find((task) => task.id === current.id)!;
    expect(restored.dueDate).toBe(TODAY);
    const gone = await admin.from('task_completions').select('id').eq('id', record.id).maybeSingle();
    expect(gone.data).toBeNull();
  });
});

describe('Recently deleted', () => {
  it('refuses to complete a deleted task', async () => {
    const added = await addTask(ctx, `${MARK} trash`, {});
    ids.push(added.task.id);
    await deleteTask(ctx, added.task.id, false);
    await expect(doneTask(ctx, added.task.id)).rejects.toThrow(/Recently deleted/);
    const still = (await loadSnapshot(ctx.scope)).tasks.find((task) => task.id === added.task.id)!;
    expect(still.completedAt).toBeNull();
    expect(still.deletedAt).not.toBeNull();
  });
});
