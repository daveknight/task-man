import { addDays, type ISODate } from '@app/core';

/** Sample chores for the planner week. They are not tasks: no complete, edit, or sheet. */
export interface MockChore {
  id: string;
  title: string;
  date: ISODate;
}

/** One or two chores on each weekday, so a viewed week looks full. */
const BY_WEEKDAY: readonly (readonly string[])[] = [
  ['Sweep the kitchen', 'Wipe counters'],
  ['Water the herbs'],
  ['Change towels', 'Empty bathroom bin'],
  ['Fold laundry'],
  ['Vacuum living room'],
  ['Meal prep'],
  ['Clean the fridge'],
];

/** Mock chores for the Monday-start week that begins on `weekStart`. */
export function mockChoresForWeek(weekStart: ISODate): MockChore[] {
  const chores: MockChore[] = [];
  for (let i = 0; i < 7; i++) {
    const date = addDays(weekStart, i);
    for (const [index, title] of BY_WEEKDAY[i]!.entries()) {
      chores.push({ id: `chore:${date}:${index}`, title, date });
    }
  }
  return chores;
}
