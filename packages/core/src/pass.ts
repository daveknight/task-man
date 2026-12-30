import { addDays } from './dates.ts';
import { planOccurrence, type OccurrencePlan, type OccurrenceRecord } from './repeat.ts';
import type { ISODate, Task } from './types.ts';

/** The day a task with Expires after due date leaves the board: the day after its due date. */
export function passDay(due: ISODate): ISODate {
  return addDays(due, 1);
}

/**
 * True when this open task should pass on `today`. Due today stays. With no due date, or with the
 * checkbox off, behavior stays as today: the task remains overdue.
 */
export function shouldPass(task: Task, today: ISODate): boolean {
  return !task.deletedAt && !task.completedAt && !!task.expiresAfterDue && !!task.dueDate && task.dueDate < today;
}

/**
 * Passes the current occurrence. The recorded day is the day after the due date, even when the
 * board notices later. A repeating task advances like a skip; a one-off is completed so it leaves
 * the board. The log reads the `pass` row and shows Expired, not Done.
 */
export function planPass(input: {
  id: string;
  task: Task;
  today: ISODate;
  now: string;
  historyCount: number;
  sortKey: string | null;
  homeSortKey?: string | null;
  prior?: readonly OccurrenceRecord[];
}): OccurrencePlan {
  const { task, today } = input;
  if (!shouldPass(task, today)) throw new Error(`"${task.title}" does not pass on ${today}`);
  return planOccurrence({
    id: input.id,
    task,
    kind: 'pass',
    on: passDay(task.dueDate!),
    now: input.now,
    historyCount: input.historyCount,
    sortKey: input.sortKey,
    homeSortKey: input.homeSortKey,
    prior: input.prior,
  });
}
