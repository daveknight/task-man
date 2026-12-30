import { actionsFor, assigneeOf, dueGroupFor, subtaskCount, waitingStateFor, type ActionContext, type ActionGroup, type ISODate, type Preset, type RowActions, type Task } from '@app/core';
import { useEffect, useId, useRef, useState, type CSSProperties, type ReactElement, type ReactNode } from 'react';
import { Icon } from '@/components/icon';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { dayLabel, longDate } from '@/lib/day-label';
import { prefersReducedMotion, rowOpenSuppressed, TAP_HIGHLIGHT_MS, useDropped } from '@/lib/transient';
import { useOnline } from '@/lib/online';
import { useMediaQuery } from '@/lib/use-media-query';
import { cn } from '@/lib/utils';
import { useBoardActions, type BoardActions } from './board-actions';
import { InlineTitle } from './inline-title';
import { PresetPanel } from './preset-panel';
import { PHONE_QUERY, TWO_PANE_QUERY } from './surface';
import { SwipeableRow } from './swipe-row';
import { TagChips } from './tag-chip';

export interface TaskRowProps {
  task: Task;
  today: ISODate;
  context?: ActionContext;
  className?: string;
  style?: CSSProperties;
  selected?: boolean;
  /** The drag handle, in the column left of the checkbox. Rows that can't be dragged leave the column empty so titles still line up. */
  handle?: ReactNode;
  /** Home todos hide tags and show who has the task. */
  home?: boolean;
}

function DateMeta({ icon, date, today }: { icon: 'waiting'; date: ISODate; today: ISODate }) {
  return (
    <span className="inline-flex items-center gap-1 text-footnote whitespace-nowrap text-muted-foreground">
      <Icon name={icon} className="size-3.5" />
      <span className="optical-center">{dayLabel(date, today)}</span>
    </span>
  );
}

/** The due date's icon and label. The icon keeps the Due action's orange (quiet once the task is done) and matches the quick-action icon's size. */
function DueLabel({ task, today }: { task: Task; today: ISODate }) {
  const done = !!task.completedAt;
  const open = !done && !task.deletedAt;
  const overdue = open && !!task.dueDate && task.dueDate < today;
  const dueToday = open && task.dueDate === today;
  const tone = overdue ? 'text-overdue font-medium' : dueToday ? 'text-link font-medium' : 'text-muted-foreground';
  return (
    <>
      <Icon name="dueDate" className={cn('size-4', open ? 'text-flag' : 'text-muted-foreground')} />
      <span data-slot="due-label" className={cn('optical-center text-footnote whitespace-nowrap', tone, done && 'line-through')}>
        {dayLabel(task.dueDate!, today)}
      </span>
    </>
  );
}

/**
 * The due date as the button that edits it: icon and date together, one target for the Due quick picks. It
 * stays in the row at rest, where the other quick actions appear only on hover, and its padding is pulled
 * back so the date lines up with a row that has none.
 */
function DueButton({ task, group, today, disabled }: { task: Task; group: ActionGroup; today: ISODate; disabled?: boolean }) {
  return (
    <PresetPopover
      task={task}
      group={group}
      align="end"
      trigger={<Button variant="ghost" size="sm" aria-label={`Due ${dayLabel(task.dueDate!, today)}`} disabled={disabled} className="-mr-1.5 h-7 gap-1 px-1.5 text-footnote font-normal" />}
    >
      <DueLabel task={task} today={today} />
    </PresetPopover>
  );
}

/** Dates and flag at the end of the row. A task hidden until later shows its hide-until date with an hourglass. */
function TrailingMeta({ id, task, today, onClick, dueGroup, disabled, home }: { id: string; task: Task; today: ISODate; onClick: () => void; /** Makes the due date the button that edits it. */ dueGroup?: ActionGroup | null; disabled?: boolean; home?: boolean }) {
  const waiting = !task.completedAt && !task.deletedAt && task.status === 'waiting' ? waitingStateFor(task, today) : null;
  const hiddenUntil = waiting === 'later' ? task.hideUntil : null;
  const subtasks = subtaskCount(task.subtasks);
  const hasTags = !home && (task.tags?.length ?? 0) > 0;
  if (!hiddenUntil && !task.dueDate && !task.flagged && subtasks.total === 0 && !hasTags && !task.repeat) return null;
  return (
    <span id={id} data-slot="trailing-meta" className="flex shrink-0 items-center gap-2" onClick={onClick}>
      {!home && <TagChips tags={task.tags} className="max-md:hidden" />}
      {subtasks.total > 0 && (
        <span data-slot="subtask-count" role="img" aria-label={`${subtasks.done} of ${subtasks.total} subtasks`} className="inline-flex text-muted-foreground">
          <Icon name="subtasks" className="size-3.5" />
        </span>
      )}
      {task.repeat && <Icon name="repeat" className="size-3.5 text-muted-foreground" aria-label="Repeats" data-slot="repeat-icon" />}
      {hiddenUntil && <DateMeta icon="waiting" date={hiddenUntil} today={today} />}
      {task.dueDate &&
        (dueGroup ? (
          // Its picks live in a portal that still bubbles to this span, which would open the task.
          <span className="inline-flex" onClick={(e) => e.stopPropagation()}>
            <DueButton task={task} group={dueGroup} today={today} disabled={disabled} />
          </span>
        ) : (
          <span className="inline-flex items-center gap-1">
            <DueLabel task={task} today={today} />
          </span>
        ))}
      {task.flagged && <Icon name="flag" active className="size-4 text-flag" aria-label="Flagged" />}
    </span>
  );
}

/** The Due group a row offers as its last button, whatever its own date group edits. Completed and Trash rows have none. */
export function openDueGroup(task: Task, today: ISODate, context?: ActionContext): ActionGroup | null {
  return task.completedAt || task.deletedAt ? null : dueGroupFor(task, today, context);
}

/** A group's quick picks in a popover, which closes once one is picked. */
export function PresetPopover({
  task,
  group,
  align,
  trigger,
  children,
  tooltip,
}: {
  task: Task;
  group: ActionGroup;
  align: 'start' | 'end';
  trigger: ReactElement;
  children: ReactNode;
  /** Replaces a native title. Composed onto the same button as the popover trigger. */
  tooltip?: string;
}) {
  const actions = useBoardActions();
  const [open, setOpen] = useState(false);
  const popoverTrigger = tooltip ? (
    <Tooltip>
      <TooltipTrigger render={<PopoverTrigger render={trigger} />}>{children}</TooltipTrigger>
      <TooltipContent>{tooltip}</TooltipContent>
    </Tooltip>
  ) : (
    <PopoverTrigger render={trigger}>{children}</PopoverTrigger>
  );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      {popoverTrigger}
      <PopoverContent align={align} className="w-80">
        <PresetPanel
          group={group}
          onPreset={(p) => {
            setOpen(false);
            actions?.preset(task, p);
          }}
          onPickDate={(p, date) => {
            setOpen(false);
            actions?.preset(task, p, date);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

/** A group's button: a popover of quick picks, or the action itself when it has none. */
function GroupButton({
  task,
  group,
  tone,
  actions,
  tooltip,
  disabled,
}: {
  task: Task;
  group: ActionGroup;
  tone: string;
  actions: BoardActions | null;
  /** Styled tooltip. Without one, the button keeps a native title. */
  tooltip?: string;
  /** Offline: nothing can be changed. */
  disabled?: boolean;
}) {
  const button = (
    <Button variant="ghost" size="icon-sm" aria-label={group.title} title={tooltip ? undefined : group.title} className={tone} disabled={disabled} />
  );
  if (group.presets.length === 0) {
    const onClick = () => actions?.group(task, group);
    if (!tooltip) {
      return (
        <Button variant="ghost" size="icon-sm" aria-label={group.title} title={group.title} className={tone} onClick={onClick} disabled={disabled}>
          <Icon name={group.icon} />
        </Button>
      );
    }
    return (
      <Tooltip>
        <TooltipTrigger render={<Button variant="ghost" size="icon-sm" aria-label={group.title} className={tone} onClick={onClick} disabled={disabled} />}>
          <Icon name={group.icon} />
        </TooltipTrigger>
        <TooltipContent>{tooltip}</TooltipContent>
      </Tooltip>
    );
  }
  return (
    <PresetPopover task={task} group={group} align="end" tooltip={tooltip} trigger={button}>
      <Icon name={group.icon} />
    </PresetPopover>
  );
}

/** What the always-visible Waiting buttons do. A hide-until date is "Hide until", not a second name for waiting. */
function followUpTooltip(group: ActionGroup): string {
  if (group.id === 'extendWait') return 'Hide until later';
  return group.title;
}

/**
 * Blue once the row is hovered or focused. The resting color is inherited foreground from the
 * wrapper: a `text-foreground` utility on the button itself loses to Tailwind's `:where()`
 * group-hover variant. `hover:` and `aria-expanded:` override the ghost button.
 */
const followUpTone = 'group-hover/row:text-link group-focus-within/row:text-link hover:text-link aria-expanded:text-link';

/**
 * Quick-action icon buttons, just left of the dates and flag. Shown while the row is hovered, holds
 * keyboard focus, or has a popover open. At rest they're visually hidden rather than `display: none`,
 * so they take no room yet Tab can still reach them: Chrome drops focus on an element that hides as
 * focus leaves the title. Phones leave them to the swipe actions and the sheet. Waiting rows show
 * Hide until and Move to In Progress; other rows Delete, the state groups and the date group, in that order so the
 * date sits at the right, next to the dates. A due date that is set is that last button, shown in the row's meta.
 */
function QuickActions({
  task,
  actions,
  rowActions,
  due,
  dueInRow,
  disabled,
}: {
  task: Task;
  actions: BoardActions | null;
  rowActions: RowActions;
  /** The Due group, for every open row. */
  due: ActionGroup | null;
  /** The due date is set, so the due button is in the row's meta instead. */
  dueInRow: boolean;
  disabled: boolean;
}) {
  const followUp = rowActions.placement === 'waiting';
  const dateGroup = rowActions.date && rowActions.date.id !== 'due' ? rowActions.date : null;
  return (
    <span
      data-slot="row-quick-actions"
      className="sr-only flex shrink-0 items-center gap-0.5 text-foreground group-hover/row:not-sr-only group-has-focus-visible/row:not-sr-only has-data-popup-open:not-sr-only max-sm:hidden pointer-coarse:hidden"
    >
      {followUp ? (
        rowActions.state.map((g) => <GroupButton key={g.id} task={task} group={g} tone={followUpTone} actions={actions} tooltip={followUpTooltip(g)} disabled={disabled} />)
      ) : (
        <>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={rowActions.delete.title}
            title={rowActions.delete.title}
            className="text-destructive"
            disabled={disabled}
            onClick={() => (rowActions.delete.id === 'delete' ? actions?.remove(task) : actions?.removeForever(task))}
          >
            <Icon name="trash" />
          </Button>
          {rowActions.state.map((g) => (
            <GroupButton key={g.id} task={task} group={g} tone="text-link" actions={actions} disabled={disabled} />
          ))}
          {dateGroup && <GroupButton task={task} group={dateGroup} tone="text-flag" actions={actions} disabled={disabled} />}
        </>
      )}
      {due && !dueInRow && <GroupButton task={task} group={due} tone="text-flag" actions={actions} disabled={disabled} />}
    </span>
  );
}

function presetCaption(p: Preset, today: ISODate): string | null {
  return p.effect.kind === 'set' && p.effect.date ? longDate(p.effect.date, today) : null;
}

function MenuGroup({ task, group, actions, today, disabled }: { task: Task; group: ActionGroup; actions: BoardActions | null; today: ISODate; disabled?: boolean }) {
  if (group.presets.length === 0) {
    return (
      <ContextMenuItem disabled={disabled} onClick={() => actions?.group(task, group)}>
        <Icon name={group.icon} />
        {group.title}
      </ContextMenuItem>
    );
  }
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger disabled={disabled}>
        <Icon name={group.icon} />
        {group.title}
      </ContextMenuSubTrigger>
      <ContextMenuSubContent>
        {group.presets.map((p) => {
          const caption = presetCaption(p, today);
          return (
            <ContextMenuItem
              key={p.id}
              onClick={() => (p.effect.kind === 'pick' ? actions?.showPresets(task, group, p) : actions?.preset(task, p))}
            >
              <Icon name={p.icon} />
              <span className="optical-center flex-1">{p.label}</span>
              {caption && <span className="optical-center ml-4 text-footnote text-muted-foreground">{caption}</span>}
            </ContextMenuItem>
          );
        })}
      </ContextMenuSubContent>
    </ContextMenuSub>
  );
}

export function RowContextMenu({
  task,
  rowActions,
  today,
  context,
  children,
}: {
  task: Task;
  rowActions: RowActions;
  today: ISODate;
  context?: ActionContext;
  children: ReactNode;
}) {
  const actions = useBoardActions();
  const online = useOnline();
  const disabled = !online;
  const due = rowActions.date?.id === 'due' ? null : openDueGroup(task, today, context);
  const active = rowActions.placement !== 'completed' && rowActions.placement !== 'trash';
  return (
    <ContextMenu>
      <ContextMenuTrigger render={<div className="group/ctx" />}>{children}</ContextMenuTrigger>
      <ContextMenuContent className="min-w-52">
        {active && (
          <>
            <ContextMenuItem disabled={disabled} onClick={() => actions?.complete(task)}>
              <Icon name="complete" />
              Complete
            </ContextMenuItem>
            <ContextMenuItem disabled={disabled} onClick={() => actions?.toggleFlag(task)}>
              <Icon name="flag" active={!!task.flagged} className="text-flag" />
              {task.flagged ? 'Remove flag' : 'Flag'}
            </ContextMenuItem>
            <ContextMenuSeparator />
          </>
        )}
        {rowActions.date && <MenuGroup task={task} group={rowActions.date} actions={actions} today={today} disabled={disabled} />}
        {due && <MenuGroup task={task} group={due} actions={actions} today={today} disabled={disabled} />}
        {rowActions.state.map((g) => (
          <MenuGroup key={g.id} task={task} group={g} actions={actions} today={today} disabled={disabled} />
        ))}
        <ContextMenuSeparator />
        <ContextMenuItem
          variant="destructive"
          disabled={disabled}
          onClick={() => (rowActions.delete.id === 'delete' ? actions?.remove(task) : actions?.removeForever(task))}
        >
          <Icon name="trash" />
          {rowActions.delete.title}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** One task in a section: the checkbox and title, with icons for flag and dates. */
export function TaskRowContent({
  task,
  today,
  className,
  style,
  selected,
  rowActions,
  hover,
  editableTitle,
  handle,
  context,
  home,
}: TaskRowProps & { rowActions: RowActions; hover?: boolean; editableTitle?: boolean }) {
  const actions = useBoardActions();
  const online = useOnline();
  const household = actions?.household;
  const assignee = home ? assigneeOf(task, household?.members ?? []) : undefined;
  const canTake = !!home && !task.assigneeId && !task.completedAt && !task.deletedAt && !!household?.memberId;
  const metaId = useId();
  const done = !!task.completedAt;
  const dropped = useDropped(task.id);
  const phone = useMediaQuery(PHONE_QUERY);
  const [tapped, setTapped] = useState(false);
  const tapTimer = useRef<number>(0);
  useEffect(() => () => window.clearTimeout(tapTimer.current), []);
  const openTask = () => {
    if (!actions || rowOpenSuppressed()) return;
    if (!phone || prefersReducedMotion()) {
      actions.open(task);
      return;
    }
    setTapped(true);
    window.clearTimeout(tapTimer.current);
    tapTimer.current = window.setTimeout(() => {
      setTapped(false);
      if (!rowOpenSuppressed()) actions.open(task);
    }, TAP_HIGHLIGHT_MS);
  };
  const stopDrag = phone ? (e: { stopPropagation: () => void }) => e.stopPropagation() : undefined;
  // Every open row ends its quick actions with Due. With a due date set, that button is the date itself, in the row's meta.
  const due = hover ? openDueGroup(task, today, context) : null;
  const dueInRow = !!due && !!task.dueDate;
  return (
    <div
      data-slot="task-row"
      data-task-id={task.id}
      data-selected={selected || undefined}
      data-tapped={tapped || undefined}
      className={cn(
        'group/row relative flex min-h-row items-center gap-row-gap bg-card pr-row-x outline-none data-selected:bg-accent group-data-popup-open/ctx:bg-accent',
        phone && 'pl-row-x select-none [-webkit-touch-callout:none]',
        className,
      )}
      style={style}
    >
      <span
        data-slot="drop-highlight"
        data-active={dropped || undefined}
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-link/15 opacity-0 transition-opacity duration-700 ease-out data-active:opacity-100 data-active:duration-0 motion-reduce:transition-none"
      />
      <span
        data-slot="tap-highlight"
        data-active={tapped || undefined}
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-accent opacity-0 data-active:opacity-100"
      />
      {!phone && (
        <span data-slot="drag-handle-area" className="flex w-handle shrink-0 items-center justify-center self-stretch">
          {handle}
        </span>
      )}
      {/* TouchSensor listens for touchstart, so the checkbox has to stop that as well as pointerdown. */}
      <span className="flex shrink-0" onPointerDown={stopDrag} onTouchStart={stopDrag}>
        <Checkbox
          aria-label={`Complete ${task.title}`}
          checked={done}
          disabled={!!task.deletedAt || !online}
          onCheckedChange={(checked) => (checked ? actions?.complete(task) : actions?.markNotDone(task))}
        />
      </span>
      {editableTitle ? (
        <div className="relative flex min-h-row min-w-0 flex-1 items-center">
          <button
            type="button"
            aria-label={task.title}
            aria-describedby={metaId}
            onClick={openTask}
            className="absolute inset-0 rounded-sm outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50"
          />
          <InlineTitle task={task} className={cn(done && 'text-muted-foreground line-through')} />
        </div>
      ) : (
        <button
          type="button"
          onClick={openTask}
          aria-describedby={metaId}
          className="flex min-h-row min-w-0 flex-1 items-center gap-2 rounded-sm text-left outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50"
        >
          <span data-slot="task-title" className={cn('min-w-0 flex-1 truncate text-body optical-center', done && 'text-muted-foreground line-through')}>{task.title}</span>
        </button>
      )}
      {hover && <QuickActions task={task} actions={actions} rowActions={rowActions} due={due} dueInRow={dueInRow} disabled={!online} />}
      {home && assignee && (
        <span data-slot="assignee-name" className="optical-center shrink-0 text-footnote text-muted-foreground">
          {assignee.displayName}
        </span>
      )}
      {canTake && (
        <Button
          size="sm"
          data-slot="take"
          disabled={!online}
          className="pointer-coarse:h-control"
          onPointerDown={stopDrag}
          onTouchStart={stopDrag}
          onClick={(event) => {
            event.stopPropagation();
            void actions?.assign(task, household!.memberId);
          }}
        >
          Take
        </Button>
      )}
      <TrailingMeta id={metaId} task={task} today={today} onClick={openTask} dueGroup={dueInRow ? due : null} disabled={!online} home={home} />
    </div>
  );
}

/** A row: swipe actions on touch screens; right-click menu and hover buttons with a mouse. */
export function TaskRow(props: TaskRowProps) {
  const rowActions = actionsFor(props.task, props.today, props.context);
  const touch = useMediaQuery('(pointer: coarse)');
  const twoPane = useMediaQuery(TWO_PANE_QUERY);
  if (touch) return <SwipeableRow {...props} rowActions={rowActions} />;
  return (
    <RowContextMenu task={props.task} rowActions={rowActions} today={props.today} context={props.context}>
      <TaskRowContent {...props} rowActions={rowActions} hover editableTitle={twoPane} />
    </RowContextMenu>
  );
}
