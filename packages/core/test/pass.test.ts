import { describe, expect, it } from 'vitest';
import {
  buildCompletedLog,
  planPass,
  planUndoOccurrence,
  setDueDate,
  shouldPass,
  taskHistory,
  isOccurrenceHistory,
  type RepeatRule,
  type Task,
} from '../src/index.ts';

const NOW = '2026-11-19T19:00:00.000Z';

function task(fields: Partial<Task> = {}): Task {
  return {
    id: 'bill',
    title: 'Pay the bill',
    status: 'open',
    dueDate: '2026-11-18',
    expiresAfterDue: true,
    ...fields,
  };
}

const daily: RepeatRule = { mode: 'schedule', freq: 'daily', interval: 1 };

describe('expires after due date', () => {
  it('stays on the due day and passes the day after', () => {
    expect(shouldPass(task(), '2026-11-18')).toBe(false);
    expect(shouldPass(task(), '2026-11-19')).toBe(true);
    expect(shouldPass(task({ expiresAfterDue: false }), '2026-11-19')).toBe(false);
    expect(shouldPass(task({ dueDate: null, expiresAfterDue: false }), '2026-11-19')).toBe(false);
  });

  it('passes a one-off off the board and records Expired, not Done', () => {
    const planned = planPass({ id: 'pass-1', task: task(), today: '2026-11-19', now: NOW, historyCount: 0, sortKey: 'pos' });
    expect(planned.outcome).toBe('end');
    expect(planned.record).toMatchObject({ kind: 'pass', occurrenceDue: '2026-11-18', completedOn: '2026-11-19' });
    expect(planned.task.completedOn).toBe('2026-11-19');

    const log = buildCompletedLog([planned.task], [planned.record], '2026-11-19');
    expect(log.weeks[0]?.days[0]?.entries[0]).toMatchObject({ title: 'Pay the bill', finish: 'passed', occurrenceDue: '2026-11-18' });

    const history = taskHistory(planned.task, [planned.record], 'pos').filter(isOccurrenceHistory);
    expect(history[0]).toMatchObject({ kind: 'pass', action: 'passed', label: 'Expired', undoable: true });
  });

  it('advances a repeating task and leaves a repeating task without the checkbox overdue', () => {
    const repeating = task({ id: 'plants', title: 'Water the plants', repeat: daily });
    const planned = planPass({ id: 'pass-r', task: repeating, today: '2026-11-19', now: NOW, historyCount: 0, sortKey: 'a0' });
    expect(planned.outcome).toBe('advance');
    expect(planned.task.dueDate).toBe('2026-11-19');
    expect(planned.task.completedAt ?? null).toBeNull();
    expect(planned.task.expiresAfterDue).toBe(true);
    expect(shouldPass(task({ repeat: daily, expiresAfterDue: false }), '2026-11-19')).toBe(false);
  });

  it('undo restores the occurrence and turns the checkbox off', () => {
    const planned = planPass({ id: 'pass-1', task: task(), today: '2026-11-19', now: NOW, historyCount: 0, sortKey: 'pos' });
    const restored = planUndoOccurrence(planned.task, planned.record, 0, 'pos');
    expect(restored.task.completedAt ?? null).toBeNull();
    expect(restored.task.dueDate).toBe('2026-11-18');
    expect(restored.task.expiresAfterDue).toBe(false);
    expect(restored.markUndone).toBe(true);
    expect(shouldPass(restored.task, '2026-11-19')).toBe(false);

    const undone = { ...planned.record, undoneAt: NOW };
    const history = taskHistory(restored.task, [undone], 'pos').filter(isOccurrenceHistory);
    expect(history[0]).toMatchObject({ kind: 'pass', label: 'Expired', undoable: false, undoneAt: NOW });
    expect(buildCompletedLog([restored.task], [undone], '2026-11-19').weeks).toEqual([]);
  });

  it('clears the checkbox when the due date is removed', () => {
    const cleared = setDueDate(task(), null).task;
    expect(cleared.dueDate).toBeNull();
    expect(cleared.expiresAfterDue).toBe(false);
  });

  it('undo of a pass turns Expires after due date off on an unclaimed repeating household task', () => {
    const repeating = task({
      id: 'bins',
      title: 'Bins out',
      repeat: daily,
      householdId: 'house',
      assigneeId: null,
      expiresAfterDue: true,
    });
    const planned = planPass({ id: 'pass-house', task: repeating, today: '2026-11-19', now: NOW, historyCount: 0, sortKey: 'home' });
    expect(planned.task.expiresAfterDue).toBe(true);
    const restored = planUndoOccurrence(planned.task, planned.record, 0, null);
    expect(restored.task.dueDate).toBe('2026-11-18');
    expect(restored.task.expiresAfterDue).toBe(false);
    expect(restored.task.assigneeId ?? null).toBeNull();
    expect(shouldPass(restored.task, '2026-11-19')).toBe(false);
  });

  it('lets Home todos undo a one-off pass from the home order, even when the main key differs', () => {
    const planned = planPass({
      id: 'pass-home',
      task: task(),
      today: '2026-11-19',
      now: NOW,
      historyCount: 0,
      sortKey: 'main-pos',
      homeSortKey: 'home-pos',
    });
    expect(planned.record.snapshot.homeSortKey).toBe('home-pos');
    expect(taskHistory(planned.task, [planned.record], 'home-pos', [], true).filter(isOccurrenceHistory)[0]?.undoable).toBe(true);
    expect(taskHistory(planned.task, [planned.record], 'main-pos', [], true).filter(isOccurrenceHistory)[0]?.undoable).toBe(false);
    const restored = planUndoOccurrence(planned.task, planned.record, 0, 'home-pos', true);
    expect(restored.sortKey).toBe('home-pos');
    expect(restored.task.dueDate).toBe('2026-11-18');
    expect(() => planUndoOccurrence(planned.task, planned.record, 0, 'main-pos', true)).toThrow(/edited/);
  });
});
