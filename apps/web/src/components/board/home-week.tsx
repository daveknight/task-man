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

function TaskGroup({
  label,
  date,
  tasks,
  today,
  selectedId,
}: {
  label: string;
  date?: ISODate;
  tasks: readonly Task[];
  today: ISODate;
  selectedId?: string | null;
}) {
  const labelId = useId();
  if (tasks.length === 0 && !date) return null;
  return (
    <div data-home-day={date} data-home-group={date ? undefined : label}>
      <DayHeading id={labelId} label={label} />
      {tasks.length > 0 && (
        <RowList role="list" aria-labelledby={labelId} className="max-sm:rounded-none">
          {tasks.map((task) => (
            <div key={task.id} role="listitem">
              <TaskRow task={task} today={today} selected={task.id === selectedId} home />
            </div>
          ))}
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
          today={today}
          selectedId={selectedId}
        />
      ))}
      <TaskGroup label="No due date" tasks={week.undated} today={today} selectedId={selectedId} />
      <TaskGroup label="Later" tasks={week.later} today={today} selectedId={selectedId} />
    </div>
  );
}
