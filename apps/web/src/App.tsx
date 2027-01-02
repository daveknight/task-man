import { APP_NAME, buildBoard, buildCompletedLog, clampHomeWeekOffset, onCompletedLog, onHomeTodos, onPersonalBoard, onPersonalTrash, type Task } from '@app/core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from './auth/auth-gate.tsx';
import { OverlayHistoryProvider } from './lib/use-overlay-history.tsx';
import { BoardActionsProvider } from './components/board/board-actions.tsx';
import { BoardView, RowList } from './components/board/board-view.tsx';
import { SearchDialog } from './components/board/search-dialog.tsx';
import { TWO_PANE_QUERY } from './components/board/surface.tsx';
import { TaskPane, TaskSheet } from './components/board/task-sheet.tsx';
import { CaptureSheet } from './components/board/capture-sheet.tsx';
import { CompletedLogView } from './components/board/completed-log.tsx';
import { HomeWeekView } from './components/board/home-week.tsx';
import { SettingsDialog } from './components/board/settings-dialog.tsx';
import { AddTaskFab, FAB_CLEARANCE, Toolbar } from './components/board/toolbar.tsx';
import { Icon } from './components/icon.tsx';
import { Toaster } from './components/ui/sonner.tsx';
import { useQueryClient } from '@tanstack/react-query';
import { useSnapshot, useTaskWrites, type TaskWrites } from './data/board-data.ts';
import { saveCapture } from './data/capture.ts';
import { longDate } from './lib/day-label.ts';
import { usePersistedBoolean } from './lib/persisted.ts';
import { useToday } from './lib/today.ts';
import { useOnline } from './lib/online.ts';
import { useMediaQuery } from './lib/use-media-query.ts';
import { supabaseConfigured } from './supabase.ts';

/** The quick-add row at the top of the board. New tasks go to the top of Ready; Enter adds and stays open for the next one. */
function QuickAdd({ writes, onClose }: { writes: TaskWrites; onClose: () => void }) {
  const [title, setTitle] = useState('');
  const add = () => {
    const trimmed = title.trim();
    if (!trimmed) return;
    setTitle('');
    void writes
      .add({ id: crypto.randomUUID(), title: trimmed, description: '', status: 'open', flagged: false, startDate: null, hideUntil: null, dueDate: null })
      .catch(() => {});
  };
  return (
    <RowList className="mb-section-gap max-sm:-mx-row-x max-sm:rounded-none">
      <label className="flex min-h-row items-center gap-row-gap pr-row-x pl-task-lead">
        <span className="flex size-checkbox items-center justify-center text-link">
          <Icon name="add" weight="bold" className="size-icon" />
        </span>
        <input
          autoFocus
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') add();
            if (e.key === 'Escape') onClose();
          }}
          onBlur={() => !title.trim() && onClose()}
          placeholder="New task"
          aria-label="New task"
          className="min-w-0 flex-1 bg-transparent text-body outline-none placeholder:text-muted-foreground"
        />
      </label>
    </RowList>
  );
}

export function App() {
  return <OverlayHistoryProvider>{(overlay) => <AppScreen overlay={overlay} />}</OverlayHistoryProvider>;
}

function AppScreen({ overlay }: { overlay: { taskId: string | null; log: boolean; home: boolean; openTask: (taskId: string) => void; closeTask: () => void; openLog: () => void; closeLog: () => void; openHome: () => void; closeHome: () => void } }) {
  const { taskId, log: showingLog, home: showingHome, openTask, closeTask, openLog, closeLog, openHome, closeHome } = overlay;
  const auth = useAuth();
  const today = useToday();
  const snapshot = useSnapshot();
  const writes = useTaskWrites(today, showingHome);
  const queryClient = useQueryClient();
  const twoPane = useMediaQuery(TWO_PANE_QUERY);
  const online = useOnline();
  const [showTrash, setShowTrash] = useState(false);
  const view = showingLog ? 'log' : showingHome ? 'home' : showTrash ? 'trash' : 'board';
  const [showCompleted, setShowCompleted] = usePersistedBoolean('board:showCompleted', false);
  const [adding, setAdding] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [homeWeekOffset, setHomeWeekOffset] = useState(0);

  useEffect(() => {
    if (!showingHome) setHomeWeekOffset(0);
  }, [showingHome]);

  useEffect(() => {
    if (!online) setCapturing(false);
  }, [online]);

  // Midnight and coming back online change the day the snapshot was loaded for. Reload so
  // any task whose due day has gone by is passed before the board paints.
  const snapshotDay = useRef({ today, online });
  useEffect(() => {
    if (snapshotDay.current.today === today && snapshotDay.current.online === online) return;
    snapshotDay.current = { today, online };
    if (online) void queryClient.invalidateQueries({ queryKey: ['snapshot', auth.userId] });
  }, [online, today, queryClient]);
  const [searching, setSearching] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const appRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    document.title = APP_NAME;
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearching(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Floating layers (menus, dialogs, toasts) are portaled outside the app container, so they never count as off the list.
  const paneOpen = twoPane && !!taskId;
  useEffect(() => {
    if (!paneOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Element;
      if (e.button !== 0 || !e.isPrimary || !appRef.current?.contains(target) || target.closest('header, [data-slot=task-row], [data-slot=task-pane]')) return;
      closeTask();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [paneOpen, closeTask]);

  const data = snapshot.data;
  const boardTasks = useMemo(() => {
    if (!data) return [];
    if (view === 'trash') return data.tasks.filter((task) => onPersonalTrash(task, data.household));
    if (view === 'home') return data.tasks.filter((task) => onHomeTodos(task));
    return data.tasks.filter((task) => onPersonalBoard(task, data.household));
  }, [data, view]);
  const positions = view === 'home' ? (data?.homePositions ?? (data ? new Map<string, string>() : undefined)) : data?.positions;
  const board = useMemo(
    () => (data && positions ? buildBoard(boardTasks, positions, today, view === 'trash' ? { showTrash: true } : { showCompleted }) : null),
    [data, boardTasks, positions, today, view, showCompleted],
  );
  const shown = useMemo(() => (board && view === 'trash' ? { ...board, sections: board.sections.filter((s) => s.id === 'trash') } : board), [board, view]);
  const log = useMemo(() => (data ? buildCompletedLog(data.tasks.filter((task) => onCompletedLog(task, data.household)), data.completions, today) : null), [data, today]);
  const selected = data?.tasks.find((t) => t.id === taskId) ?? null;

  // A link can name a task the signed-in user no longer has. Wait until this visit has
  // loaded the board, so a cached copy can't dismiss a task that is about to arrive.
  useEffect(() => {
    if (!snapshot.isFetchedAfterMount || !taskId || !data) return;
    if (!data.tasks.some((task) => task.id === taskId)) closeTask();
  }, [snapshot.isFetchedAfterMount, data, taskId, closeTask]);

  const open = useCallback(
    (task: Task) => {
      openTask(task.id);
    },
    [openTask],
  );

  const error = !supabaseConfigured
    ? import.meta.env.DEV
      ? 'Local Supabase is not running. Start it with `npm run db:start`, then restart the dev server.'
      : 'This build has no Supabase address. It needs VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.'
    : snapshot.error && !data
      ? snapshot.error.message
      : null;
  const empty = shown && shown.sections.every((s) => s.count === 0);

  return (
    <BoardActionsProvider today={today} writes={writes} onOpen={open}>
      <div ref={appRef} className="flex min-h-dvh">
        <main className={`mx-auto flex min-h-dvh w-full max-w-2xl min-w-0 flex-col px-row-x pb-[max(2rem,env(safe-area-inset-bottom))] ${view === 'board' || view === 'home' ? FAB_CLEARANCE : ''}`}>
          {view === 'log' ? (
            <Toolbar title="Completed log" subtitle="Finished tasks, and tasks that expired after their due date." onBack={closeLog} />
          ) : view === 'home' ? (
            <Toolbar
              title="Home todos"
              subtitle="Household tasks. Take one to put it on your board."
              onBack={closeHome}
              onAdd={() => {
                setCapturing(false);
                setAdding(true);
              }}
              addDisabled={!online}
            />
          ) : view === 'trash' ? (
            <Toolbar title="Recently deleted" subtitle="Deleted tasks are removed for good after 30 days." onBack={() => setShowTrash(false)} />
          ) : (
            <Toolbar
              title={APP_NAME}
              subtitle={longDate(today, today)}
              onSearch={() => setSearching(true)}
              onCapture={() => {
                setAdding(false);
                setCapturing(true);
              }}
              onAdd={() => {
                setCapturing(false);
                setAdding(true);
              }}
              addDisabled={!online}
              menu={{
                showCompleted,
                onShowCompletedChange: setShowCompleted,
                onCompletedLog: openLog,
                onHomeTodos: openHome,
                onTrash: () => setShowTrash(true),
                onSettings: () => setSettingsOpen(true),
                account: auth.email ? { email: auth.email, onSignOut: () => void auth.signOut() } : undefined,
              }}
            />
          )}
          <div className="pt-2">
            {!online && (
              <p className="mb-3 flex items-center gap-row-gap rounded-xl bg-notice px-row-x py-2.5 text-body text-notice-foreground" role="status" data-slot="offline-banner">
                <Icon name="offline" weight="bold" className="size-5 shrink-0 text-flag" />
                <span>No connection. Tasks below show last loaded state and cannot be edited until you're back online.</span>
              </p>
            )}
            {error && <p className="px-row-x text-destructive">{error}</p>}
            {(view === 'board' || view === 'home') && adding && online && <QuickAdd writes={writes} onClose={() => setAdding(false)} />}
            {view === 'log' && log && log.weeks.length === 0 && (
              <p className="px-row-x py-8 text-center text-muted-foreground" data-slot="empty">
                Nothing finished yet.
              </p>
            )}
            {view === 'log' && log && log.weeks.length > 0 && <CompletedLogView log={log} today={today} tasks={data?.tasks ?? []} />}
            {view !== 'log' && view !== 'home' && empty && (
              <p className="px-row-x py-8 text-center text-muted-foreground" data-slot="empty">
                {view === 'trash' ? 'Recently deleted is empty' : 'No tasks yet.'}
              </p>
            )}
            {view === 'home' && data && (
              <HomeWeekView
                tasks={boardTasks}
                today={today}
                offset={homeWeekOffset}
                onOffsetChange={(next) => setHomeWeekOffset(clampHomeWeekOffset(next))}
                selectedId={twoPane || selected ? taskId : null}
                showCompleted={showCompleted}
              />
            )}
            {view !== 'log' && view !== 'home' && shown && data && positions && <BoardView board={shown} today={today} positions={online ? positions : undefined} selectedId={twoPane || selected ? taskId : null} actionContext={(task) => ({ recurring: task.repeat != null })} />}
          </div>
        </main>
        {/* The pane's room is always reserved, so the list stays put when a task is selected. */}
        {twoPane && (
          <div className="flex w-[400px] shrink-0 justify-end">
            <TaskPane task={selected} today={today} onClose={closeTask} hideTags={view === 'home'} />
          </div>
        )}
      </div>
      {(view === 'board' || view === 'home') && (
        <AddTaskFab
          disabled={!online}
          onCapture={
            view === 'board'
              ? () => {
                  setAdding(false);
                  setCapturing(true);
                }
              : undefined
          }
          onAdd={() => {
            setCapturing(false);
            setAdding(true);
          }}
        />
      )}
      <CaptureSheet
        open={view === 'board' && capturing && online}
        onOpenChange={setCapturing}
        today={today}
        tags={data?.tags.map((tag) => tag.name) ?? []}
        tasks={data?.tasks ?? []}
        onApply={(cards) => saveCapture(cards, writes, today)}
      />
      {!twoPane && <TaskSheet task={selected} today={today} open={!!selected} hideTags={view === 'home'} onOpenChange={(next) => { if (!next) closeTask(); }} />}
      <SearchDialog open={searching} onOpenChange={setSearching} today={today} onOpen={open} />
      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
      <Toaster position="bottom-center" />
    </BoardActionsProvider>
  );
}
