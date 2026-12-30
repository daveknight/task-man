/**
 * Expires after due date against local Supabase. A pass is a task_completions row with kind pass.
 * Undo keeps that row, marked undone, and turns the checkbox off.
 */
import { isOccurrenceHistory } from '@app/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyDuePasses, loadSnapshot } from '@app/data';
import { loadCompletedLog } from '../src/commands.ts';
import { adminClient, devUserId } from '../src/db.ts';
import { addTask, editTask, historyTask, showTask, undoneTask, type Context } from '../src/tasks.ts';

const MARK = `xp${Date.now().toString(36)}`;
const TODAY = '2026-11-18';
const NEXT = '2026-11-19';

const admin = adminClient();
let ctx: Context;
const ids: string[] = [];
const name = (label: string) => `${MARK} ${label}`;

async function add(label: string, options: Parameters<typeof addTask>[2]) {
  const result = await addTask(ctx, name(label), options);
  ids.push(result.task.id);
  return result;
}

beforeAll(async () => {
  ctx = { scope: { db: admin, userId: await devUserId(admin) }, today: TODAY, now: '2026-11-18T19:00:00.000Z' };
});

afterAll(async () => {
  if (ids.length) await admin.from('tasks').delete().in('id', ids);
});

describe('expires after due date', () => {
  it('defaults off, needs a due date, and leaves a repeating task overdue without the checkbox', async () => {
    const plain = await add('plain', { due: '2026-11-17' });
    expect(plain.task.expiresAfterDue).toBeFalsy();
    await expect(addTask(ctx, name('no due'), { expiresAfterDue: true })).rejects.toThrow(/due date/);

    const stay = await add('stay', { due: '2026-11-17', repeat: { repeat: 'daily' } });
    const later = { ...ctx, today: NEXT, now: '2026-11-19T19:00:00.000Z' };
    const shown = await showTask(later, stay.task.id);
    expect(shown.task.completedAt ?? null).toBeNull();
    expect(shown.task.dueDate).toBe('2026-11-17');
  });

  it('passes the day after the due date, shows Expired in the log, and records history', async () => {
    const created = await add('bill', { due: '2026-11-18', expiresAfterDue: true });
    expect(created.task.expiresAfterDue).toBe(true);

    const later = { ...ctx, today: NEXT, now: '2026-11-19T19:00:00.000Z' };
    const shown = await showTask(later, created.task.id);
    expect(shown.placement).toBe('completed');
    expect(shown.task.completedOn).toBe(NEXT);

    const { data: rows } = await admin.from('task_completions').select('kind,occurrence_due,completed_on,undone_at').eq('task_id', created.task.id);
    expect(rows).toEqual([{ kind: 'pass', occurrence_due: '2026-11-18', completed_on: NEXT, undone_at: null }]);

    const log = await loadCompletedLog(admin, ctx.scope.userId, NEXT);
    const entry = log.weeks.flatMap((week) => week.days.flatMap((day) => day.entries)).find((row) => row.taskId === created.task.id);
    expect(entry).toMatchObject({ finish: 'passed', occurrenceDue: '2026-11-18', completedOn: NEXT });

    const history = (await historyTask(later, created.task.id)).filter(isOccurrenceHistory);
    expect(history.map((row) => [row.kind, row.label, row.undoable])).toEqual([['pass', 'Expired', true]]);
  });

  it('undo brings the occurrence back, turns the checkbox off, and keeps the pass in history', async () => {
    const created = await add('undo', { due: '2026-11-18', expiresAfterDue: true, repeat: { repeat: 'daily' } });
    const later = { ...ctx, today: NEXT, now: '2026-11-19T19:00:00.000Z' };
    const passed = await showTask(later, created.task.id);
    expect(passed.task.dueDate).toBe(NEXT);
    expect(passed.task.expiresAfterDue).toBe(true);

    const restored = await undoneTask(later, created.task.id);
    expect(restored.task.dueDate).toBe('2026-11-18');
    expect(restored.task.expiresAfterDue).toBe(false);
    expect(restored.task.completedAt ?? null).toBeNull();

    const still = await showTask(later, created.task.id);
    expect(still.task.dueDate).toBe('2026-11-18');
    expect(still.placement).not.toBe('completed');

    const { data: rows } = await admin.from('task_completions').select('kind,undone_at').eq('task_id', created.task.id);
    expect(rows?.[0]?.kind).toBe('pass');
    expect(rows?.[0]?.undone_at).toBeTruthy();

    const history = await historyTask(later, created.task.id);
    expect(history.filter(isOccurrenceHistory).map((row) => [row.kind, row.label, row.undoable])).toEqual([['pass', 'Expired', false]]);
    expect(history.some((row) => !isOccurrenceHistory(row) && row.field === 'expiresAfterDue' && row.after === false)).toBe(true);
  });

  it('clears the checkbox when the due date is removed', async () => {
    const created = await add('clear', { due: '2026-11-20', expiresAfterDue: true });
    const edited = await editTask(ctx, created.task.id, { due: 'none' });
    expect(edited.task.dueDate ?? null).toBeNull();
    expect(edited.task.expiresAfterDue).toBeFalsy();
  });

  it('undo of a one-off pass restores the task and turns the checkbox off', async () => {
    const created = await add('once', { due: '2026-11-18', expiresAfterDue: true });
    const later = { ...ctx, today: NEXT, now: '2026-11-19T19:00:00.000Z' };
    await showTask(later, created.task.id);
    const restored = await undoneTask(later, created.task.id);
    expect(restored.task.completedAt ?? null).toBeNull();
    expect(restored.task.dueDate).toBe('2026-11-18');
    expect(restored.task.expiresAfterDue).toBe(false);
    const still = await showTask(later, created.task.id);
    expect(still.placement).not.toBe('completed');
  });

  it('catches up missed repeating days, each recorded as Expired on the day after that due date', async () => {
    const created = await add('catchup', { due: '2026-11-16', expiresAfterDue: true, repeat: { repeat: 'daily' } });
    const later = { ...ctx, today: NEXT, now: '2026-11-19T19:00:00.000Z' };
    const shown = await showTask(later, created.task.id);
    expect(shown.task.dueDate).toBe(NEXT);
    expect(shown.task.expiresAfterDue).toBe(true);
    const { data: rows } = await admin
      .from('task_completions')
      .select('kind,occurrence_due,completed_on')
      .eq('task_id', created.task.id)
      .order('occurrence_due');
    expect(rows).toEqual([
      { kind: 'pass', occurrence_due: '2026-11-16', completed_on: '2026-11-17' },
      { kind: 'pass', occurrence_due: '2026-11-17', completed_on: '2026-11-18' },
      { kind: 'pass', occurrence_due: '2026-11-18', completed_on: NEXT },
    ]);
  });

  it('undo of an unclaimed repeating household pass turns expiry off', async () => {
    const created = await add('bins', { due: '2026-11-18', tags: 'Household', repeat: { repeat: 'weekly' } });
    expect(created.task.expiresAfterDue).toBe(true);
    expect(created.task.assigneeId ?? null).toBeNull();
    const later = { ...ctx, today: NEXT, now: '2026-11-19T19:00:00.000Z' };
    const passed = await showTask(later, created.task.id);
    expect(passed.task.dueDate).toBe('2026-11-25');
    const restored = await undoneTask(later, created.task.id);
    expect(restored.task.dueDate).toBe('2026-11-18');
    expect(restored.task.expiresAfterDue).toBe(false);
    const still = await showTask(later, created.task.id);
    expect(still.task.expiresAfterDue).toBe(false);
    expect(still.task.dueDate).toBe('2026-11-18');
  });

  it('records both the main and Home todos positions on an automatic pass', async () => {
    const created = await add('home-pass', { due: '2026-11-18', expiresAfterDue: true, tags: 'Household' });
    await admin.from('task_positions').upsert([
      { user_id: ctx.scope.userId, view_id: 'main', task_id: created.task.id, sort_key: 'main-key' },
      { user_id: ctx.scope.userId, view_id: 'home', task_id: created.task.id, sort_key: 'home-key' },
    ]);
    await applyDuePasses(ctx.scope, NEXT, '2026-11-19T19:00:00.000Z');
    const snapshot = await loadSnapshot(ctx.scope);
    const record = snapshot.completions.find((row) => row.taskId === created.task.id);
    expect(record?.snapshot.sortKey).toBe('main-key');
    expect(record?.snapshot.homeSortKey).toBe('home-key');
  });
});
