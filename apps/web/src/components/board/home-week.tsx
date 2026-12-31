import {
  buildHomeWeek,
  clampHomeWeekOffset,
  HOME_WEEK_AHEAD,
  type HomeWeek,
  type ISODate,
  type Task,
} from '@app/core';
import { useId, useMemo } from 'react';
import { Icon } from '@/components/icon';
import { Button } from '@/components/ui/button';
import { paneDate, shortDate } from '@/lib/day-label';
import { mockChoresForWeek, type MockChore } from '@/lib/mock-chores';
import { RowList } from './board-view';
import { TaskRow } from './task-row';

function weekTitle(week: HomeWeek, today: ISODate): string {
  if (week.offset === 0) return 'This week';
  if (week.offset === 1) return 'Next week';
  return `${shortDate(week.start, today)} – ${shortDate(week.end, today)}`;
}

function DayHeading({ id, label }: { id: string; label: string }) {
  return (
    <p id={id} className="flex items-center gap-row-gap pb-1 pl-task-lead text-footnote font-semibold text-section-header">
      <span className="size-checkbox shrink-0" aria-hidden />
      <span className="optical-center">{label}</span>
    </p>
  );
}

/** A sample chore. It is not a task: tapping it does nothing, and it has no complete, edit, or sheet. */
function ChoreRow({ chore }: { chore: MockChore }) {
  return (
    <div
      data-slot="chore-row"
      data-chore-id={chore.id}
      className="flex min-h-row items-center gap-row-gap bg-card pr-row-x phone:pl-row-x"
    >
      <span data-slot="drag-handle-area" className="flex w-handle shrink-0 self-stretch phone:hidden" />
      <span className="flex size-checkbox shrink-0" aria-hidden />
      <span data-slot="chore-title" className="optical-center min-w-0 flex-1 truncate text-body text-muted-foreground">
        {chore.title}
      </span>
    </div>
  );
}

function TaskGroup({
  label,
  date,
  tasks,
  chores,
  today,
  selectedId,
}: {
  label: string;
  date?: ISODate;
  tasks: readonly Task[];
  chores?: readonly MockChore[];
  today: ISODate;
  selectedId?: string | null;
}) {
  const labelId = useId();
  const items = [...tasks.map((task) => ({ kind: 'task' as const, task })), ...(chores ?? []).map((chore) => ({ kind: 'chore' as const, chore }))];
  if (items.length === 0 && !date) return null;
  return (
    <div data-home-day={date} data-home-group={date ? undefined : label}>
      <DayHeading id={labelId} label={label} />
      {items.length > 0 && (
        <RowList role="list" aria-labelledby={labelId} className="max-sm:rounded-none">
          {items.map((item) =>
            item.kind === 'task' ? (
              <div key={item.task.id} role="listitem">
                <TaskRow task={item.task} today={today} selected={item.task.id === selectedId} home />
              </div>
            ) : (
              <div key={item.chore.id} role="listitem">
                <ChoreRow chore={item.chore} />
              </div>
            ),
          )}
        </RowList>
      )}
    </div>
  );
}

export function HomeWeekView({
  tasks,
  today,
  offset,
  onOffsetChange,
  selectedId,
  showCompleted,
}: {
  tasks: readonly Task[];
  today: ISODate;
  offset: number;
  onOffsetChange: (offset: number) => void;
  selectedId?: string | null;
  showCompleted?: boolean;
}) {
  const weekOffset = clampHomeWeekOffset(offset);
  const week = useMemo(() => buildHomeWeek(tasks, today, weekOffset, { showCompleted }), [tasks, today, weekOffset, showCompleted]);
  const chores = useMemo(() => mockChoresForWeek(week.start), [week.start]);
  const choresOn = (date: ISODate) => chores.filter((chore) => chore.date === date);
  const title = weekTitle(week, today);

  return (
    <div className="flex flex-col gap-section-gap max-sm:-mx-row-x max-sm:overflow-x-clip" data-slot="home-week" data-week-offset={week.offset} data-week-start={week.start}>
      <div className="flex min-h-row items-center gap-1 px-row-x">
        {week.offset > 0 ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Previous week"
            className="pointer-coarse:size-control"
            onClick={() => onOffsetChange(week.offset - 1)}
          >
            <Icon name="expand" weight="bold" className="size-5 rotate-180" />
          </Button>
        ) : (
          <span className="size-8 pointer-coarse:size-control" aria-hidden />
        )}
        <h2 className="optical-center min-w-0 flex-1 text-center text-subhead font-semibold text-section-header" data-slot="home-week-title">
          {title}
        </h2>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Next week"
          className="pointer-coarse:size-control"
          disabled={week.offset >= HOME_WEEK_AHEAD}
          onClick={() => onOffsetChange(week.offset + 1)}
        >
          <Icon name="expand" weight="bold" className="size-5" />
        </Button>
      </div>
      <TaskGroup label="Overdue" tasks={week.overdue} today={today} selectedId={selectedId} />
      {week.days.map((day) => (
        <TaskGroup
          key={day.date}
          label={paneDate(day.date, today)}
          date={day.date}
          tasks={day.tasks}
          chores={choresOn(day.date)}
          today={today}
          selectedId={selectedId}
        />
      ))}
      <TaskGroup label="No due date" tasks={week.undated} today={today} selectedId={selectedId} />
      <TaskGroup label="Later" tasks={week.later} today={today} selectedId={selectedId} />
    </div>
  );
}
