import { describe, expect, it } from 'vitest';
import { addDays, buildHomeWeek, clampHomeWeekOffset, HOME_WEEK_AHEAD, homeWeekStart, startOfWeek, type Task } from '../src/index.ts';

const TODAY = '2026-11-18'; // Wednesday
const THIS_MONDAY = '2026-11-16';

function task(fields: Partial<Task> & Pick<Task, 'id' | 'title'>): Task {
  return { status: 'open', ...fields };
}

describe('home week', () => {
  it('starts on Monday and clamps offsets to this week through 8 weeks ahead', () => {
    expect(startOfWeek(TODAY)).toBe(THIS_MONDAY);
    expect(homeWeekStart(TODAY, 0)).toBe(THIS_MONDAY);
    expect(homeWeekStart(TODAY, 1)).toBe('2026-11-23');
    expect(homeWeekStart(TODAY, 8)).toBe(addDays(THIS_MONDAY, 56));
    expect(clampHomeWeekOffset(-1)).toBe(0);
    expect(clampHomeWeekOffset(9)).toBe(HOME_WEEK_AHEAD);
    expect(homeWeekStart(TODAY, -3)).toBe(THIS_MONDAY);
    expect(homeWeekStart(TODAY, 12)).toBe(addDays(THIS_MONDAY, 56));
  });

  it('puts a due task on its day of the viewed week', () => {
    const dueToday = task({ id: 'a', title: 'Call plumber', dueDate: TODAY });
    const dueFriday = task({ id: 'b', title: 'Pay sitter', dueDate: '2026-11-20' });
    const nextWeek = task({ id: 'c', title: 'Fix fence', dueDate: '2026-11-25' });
    const week = buildHomeWeek([dueToday, dueFriday, nextWeek], TODAY, 0);
    expect(week.start).toBe(THIS_MONDAY);
    expect(week.end).toBe('2026-11-22');
    expect(week.days).toHaveLength(7);
    expect(week.days[2]!.date).toBe(TODAY);
    expect(week.days[2]!.tasks.map((row) => row.title)).toEqual(['Call plumber']);
    expect(week.days[4]!.tasks.map((row) => row.title)).toEqual(['Pay sitter']);
    expect(week.days.flatMap((day) => day.tasks.map((row) => row.title))).not.toContain('Fix fence');

    const future = buildHomeWeek([dueToday, dueFriday, nextWeek], TODAY, 1);
    expect(future.days[2]!.date).toBe('2026-11-25');
    expect(future.days[2]!.tasks.map((row) => row.title)).toEqual(['Fix fence']);
    expect(future.overdue).toEqual([]);
    expect(future.undated).toEqual([]);
  });

  it('keeps overdue, undated and later tasks on this week', () => {
    const overdue = task({ id: 'o', title: 'Overdue gutters', dueDate: '2026-11-10' });
    const undated = task({ id: 'u', title: 'Sort recycling' });
    const later = task({ id: 'l', title: 'Spring cleanup', dueDate: addDays(THIS_MONDAY, HOME_WEEK_AHEAD * 7 + 7) });
    const week = buildHomeWeek([overdue, undated, later], TODAY, 0);
    expect(week.overdue.map((row) => row.title)).toEqual(['Overdue gutters']);
    expect(week.undated.map((row) => row.title)).toEqual(['Sort recycling']);
    expect(week.later.map((row) => row.title)).toEqual(['Spring cleanup']);

    const next = buildHomeWeek([overdue, undated, later], TODAY, 1);
    expect(next.overdue).toEqual([]);
    expect(next.undated).toEqual([]);
    expect(next.later).toEqual([]);
  });

  it('hides completed tasks unless Show completed is on', () => {
    const done = task({ id: 'd', title: 'Done dishes', dueDate: TODAY, completedAt: '2026-11-18T12:00:00Z' });
    expect(buildHomeWeek([done], TODAY, 0).days[2]!.tasks).toEqual([]);
    expect(buildHomeWeek([done], TODAY, 0, { showCompleted: true }).days[2]!.tasks.map((row) => row.title)).toEqual(['Done dishes']);
  });
});
