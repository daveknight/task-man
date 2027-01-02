import { startOfWeek } from './completed-log.ts';
import { addDays } from './dates.ts';
import type { ISODate, Task } from './types.ts';

/** How far ahead Home todos can move, in weeks after this week. */
export const HOME_WEEK_AHEAD = 8;

export interface HomeWeekOptions {
  /** Include completed household tasks, matching Show completed on the board. */
  showCompleted?: boolean;
}

export interface HomeWeekDay<T extends Task = Task> {
  date: ISODate;
  tasks: T[];
}

export interface HomeWeek<T extends Task = Task> {
  today: ISODate;
  /** 0 is this week. 1 is next week, up to `HOME_WEEK_AHEAD`. */
  offset: number;
  start: ISODate;
  end: ISODate;
  /** Open tasks due before this week's Monday. Only filled on this week. */
  overdue: T[];
  days: HomeWeekDay<T>[];
  /** Tasks with no due date. Only filled on this week. */
  undated: T[];
  /** Open tasks due after the last week this view offers. Only filled on this week. */
  later: T[];
}

/** Keep a week offset inside this week through `HOME_WEEK_AHEAD`. */
export function clampHomeWeekOffset(offset: number): number {
  if (!Number.isFinite(offset)) return 0;
  return Math.min(HOME_WEEK_AHEAD, Math.max(0, Math.trunc(offset)));
}

/** Monday of the week `offset` weeks after the week that contains `today`. */
export function homeWeekStart(today: ISODate, offset: number): ISODate {
  return addDays(startOfWeek(today), clampHomeWeekOffset(offset) * 7);
}

function compareStrings(a: string | null | undefined, b: string | null | undefined): number {
  const x = a ?? '';
  const y = b ?? '';
  return x < y ? -1 : x > y ? 1 : 0;
}

function byTitleThenId(a: Task, b: Task): number {
  return compareStrings(a.title, b.title) || compareStrings(a.id, b.id);
}

function visible(task: Task, showCompleted: boolean): boolean {
  if (task.deletedAt) return false;
  if (task.completedAt && !showCompleted) return false;
  return true;
}

/**
 * Groups household tasks for one Home todos week. Days are Monday through Sunday.
 * Overdue, undated and later tasks stay on this week so they remain reachable
 * without offering a week before this one.
 */
export function buildHomeWeek<T extends Task>(
  tasks: readonly T[],
  today: ISODate,
  offset: number,
  options: HomeWeekOptions = {},
): HomeWeek<T> {
  const weekOffset = clampHomeWeekOffset(offset);
  const start = homeWeekStart(today, weekOffset);
  const end = addDays(start, 6);
  const horizon = addDays(startOfWeek(today), HOME_WEEK_AHEAD * 7 + 6);
  const showCompleted = !!options.showCompleted;
  const shown = tasks.filter((task) => visible(task, showCompleted));

  const days: HomeWeekDay<T>[] = [];
  for (let i = 0; i < 7; i++) {
    const date = addDays(start, i);
    days.push({ date, tasks: shown.filter((task) => task.dueDate === date).sort(byTitleThenId) });
  }

  const thisWeek = weekOffset === 0;
  const overdue = thisWeek
    ? shown.filter((task) => !!task.dueDate && task.dueDate < start).sort((a, b) => compareStrings(a.dueDate, b.dueDate) || byTitleThenId(a, b))
    : [];
  const undated = thisWeek ? shown.filter((task) => !task.dueDate).sort(byTitleThenId) : [];
  const later = thisWeek
    ? shown.filter((task) => !!task.dueDate && task.dueDate > horizon).sort((a, b) => compareStrings(a.dueDate, b.dueDate) || byTitleThenId(a, b))
    : [];

  return { today, offset: weekOffset, start, end, overdue, days, undated, later };
}
