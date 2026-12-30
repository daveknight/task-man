import { applyPlan, applySubtaskChange, applyTagChange, applyTaskTagChange, assignTask, HOME_VIEW_ID, isHouseholdTag, localDate, MAIN_VIEW_ID, onPersonalBoard, planChange, planNewTask, shareTask, unshareTask, type ISODate, type OccurrencePlan, type PositionWrite, type SubtaskChange, type TagChange, type Task, type TaskTagChange, type UndoPlan } from '@app/core';
import { addKid, deleteForever, insertTask, loadBoardData, loadSnapshot, searchTasks, writeAssignee, writeChange, writeOccurrence, writeSubtaskChange, writeTagChange, writeTaskTagChange, writeUndoOccurrence, type Scope, type SearchOptions, type Snapshot } from '@app/data';
import { pinnedToday } from '@/lib/today';
import { keepPreviousData, notifyManager, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';
import { toast } from 'sonner';
import { currentSession, supabase, supabaseConfigured } from '@/supabase';
import { useAuth } from '@/auth/auth-gate';
import { beginWrite, displayedSnapshot, finishWrite, loadedSnapshot, rememberLoaded, type PendingWrite } from './optimistic.ts';

export function snapshotQueryKey(userId: string) {
  return ['snapshot', userId] as const;
}

// React Query hands cache changes to components on a zero-delay timer by default. A dropped row would then
// render in its old place first, and the drag overlay's drop animation, which measures that render, would
// fly back to it. Delivering changes in the same tick keeps the board in step with the user's action.
notifyManager.setScheduler((callback) => callback());

/** The signed-in user's scope; every query runs as that user, through row-level security. */
export async function taskScope(): Promise<Scope> {
  return { db: supabase, userId: (await currentSession()).userId };
}

/** The same day the board uses: a pinned `?today=` in dev, otherwise the local calendar day. */
function boardToday(): ISODate {
  return pinnedToday() ?? localDate();
}

export function useSnapshot() {
  const { userId } = useAuth();
  return useQuery({
    queryKey: snapshotQueryKey(userId),
    enabled: supabaseConfigured && !!userId,
    queryFn: async () => {
      const current = await taskScope();
      // Files removed with a task, including by the daily purge, are queued until the
      // Storage API deletes them. A failure here must not hide the board.
      // Passes are writes. Apply them before the snapshot is read, so the board never
      // paints a task that already expired. Offline stays read-only.
      const snapshot = await loadBoardData(current, boardToday(), navigator.onLine);
      rememberLoaded(snapshot);
      return displayedSnapshot(snapshot);
    },
  });
}

/** Full-text search on the server, which also finds completed tasks the board leaves out. Never Trash. */
export function useSearch(query: string, options: SearchOptions, enabled: boolean) {
  const { userId } = useAuth();
  return useQuery({
    queryKey: ['search', userId, query, options],
    enabled: supabaseConfigured && enabled && !!userId,
    placeholderData: keepPreviousData,
    queryFn: async () => searchTasks(await taskScope(), query, options),
  });
}

export interface ChangeOptions {
  /** A drag-and-drop placement, which wins over the transition table. */
  drop?: PositionWrite[];
}

/**
 * Writes through `@app/data` with an optimistic update: the board changes at once, and a failed
 * write rolls back with an error toast. Offline, nothing is written: the board is read-only.
 */
export function useTaskWrites(today: ISODate, home = false) {
  const client = useQueryClient();
  const { userId } = useAuth();
  const snapshotKey = snapshotQueryKey(userId);
  const viewId = home ? HOME_VIEW_ID : MAIN_VIEW_ID;

  const current = useCallback((): Snapshot => {
    const raw = client.getQueryData<Snapshot>(snapshotKey);
    const snapshot = raw ?? displayedSnapshot(loadedSnapshot());
    return { ...snapshot, activities: snapshot.activities ?? [], homePositions: snapshot.homePositions ?? new Map() };
  }, [client, snapshotKey]);

  const run = useCallback(
    async (optimistic: Snapshot, write: (s: Scope) => Promise<unknown>) => {
      if (!navigator.onLine) {
        toast("You're offline. Changes are paused until you're back online.");
        throw new Error('offline');
      }
      const previous = current();
      const pending: PendingWrite = beginWrite(previous, optimistic);
      // The board must change in the same tick as the user's action. A drag's drop animation measures
      // where the row ended up the moment the drag ends, so awaiting before this would send the
      // overlay back to the row's old place. Cancelling without reverting keeps the optimistic data.
      const cancelled = client.cancelQueries({ queryKey: snapshotKey }, { revert: false });
      client.setQueryData(snapshotKey, optimistic);
      await cancelled;
      let saved = false;
      try {
        await write(await taskScope());
        saved = true;
      } catch (error) {
        finishWrite(pending, false);
        client.setQueryData(snapshotKey, displayedSnapshot(loadedSnapshot() ?? pending.before));
        toast.error(`Couldn't save: ${error instanceof Error ? error.message : String(error)}`);
        throw error;
      } finally {
        if (saved) finishWrite(pending, true);
        void client.invalidateQueries({ queryKey: snapshotKey });
        void client.invalidateQueries({ queryKey: ['search'] });
      }
    },
    [client, current, snapshotKey],
  );

  const change = useCallback(
    async (before: Task, after: Task, options: ChangeOptions = {}) => {
      const snapshot = current();
      const positions = home ? snapshot.homePositions : snapshot.positions;
      const plan = planChange(snapshot.tasks, positions, before, after, today, options.drop);
      const applied = applyPlan(snapshot.tasks, positions, after, plan);
      const next = home
        ? { ...snapshot, tasks: applied.tasks, homePositions: applied.positions }
        : { ...snapshot, tasks: applied.tasks, positions: applied.positions };
      await run(next, (s) => writeChange(s, after.id, plan, viewId));
    },
    [current, home, run, today, viewId],
  );

  const add = useCallback(
    async (task: Task) => {
      const snapshot = current();
      const householdId = snapshot.household.householdId;
      const created = home && householdId ? shareTask(task, householdId) : task;
      const positions = planNewTask(home ? snapshot.tasks.filter((row) => row.householdId) : snapshot.tasks, home ? snapshot.homePositions : snapshot.positions, created, today);
      const nextMain = new Map(snapshot.positions);
      const nextHome = new Map(snapshot.homePositions);
      for (const w of positions) {
        if (home || created.householdId) nextHome.set(w.taskId, w.sortKey);
        if (!home) nextMain.set(w.taskId, w.sortKey);
      }
      const optimistic = { ...created, createdAt: new Date().toISOString() };
      await run({ ...snapshot, tasks: [...snapshot.tasks, optimistic], positions: nextMain, homePositions: nextHome }, (s) => insertTask(s, created, positions));
    },
    [current, home, run, today],
  );

  /** One subtask write. It builds on the task as the board has it now, so quick edits one after another all land. */
  const subtask = useCallback(
    async (task: Task, change: SubtaskChange) => {
      const snapshot = current();
      const tasks = snapshot.tasks.map((t) => (t.id === task.id ? { ...t, subtasks: applySubtaskChange(t.subtasks, change) } : t));
      await run({ ...snapshot, tasks }, (s) => writeSubtaskChange(s, task.id, change));
    },
    [current, run],
  );

  /**
   * Puts one tag on or off a task. `create` is a new tag made in the same step (typed in the picker),
   * written first so the link has something to point at.
   */
  const taskTag = useCallback(
    async (task: Task, change: TaskTagChange, create?: TagChange) => {
      const snapshot = current();
      const tags = create ? applyTagChange({ tags: snapshot.tags, tasks: [] }, create).tags : snapshot.tags;
      const householdId = snapshot.household.householdId;
      const tasks = snapshot.tasks.map((t) => {
        if (t.id !== task.id) return t;
        if (change.kind === 'attach' && isHouseholdTag(change.tag, householdId) && householdId) return shareTask(t, householdId);
        if (change.kind === 'detach' && householdId && change.tagId === householdId) return unshareTask(t);
        return { ...t, tags: applyTaskTagChange(t.tags, change) };
      });
      await run({ ...snapshot, tasks, tags }, async (s) => {
        if (create) await writeTagChange(s, create);
        await writeTaskTagChange(s, task.id, change);
      });
    },
    [current, run],
  );

  /** Creates, renames or deletes a tag. A rename or delete shows on every task that has it at once. */
  const tagList = useCallback(
    async (change: TagChange) => {
      const snapshot = current();
      const next = applyTagChange({ tags: snapshot.tags, tasks: snapshot.tasks }, change);
      await run({ ...snapshot, tasks: next.tasks, tags: next.tags }, (s) => writeTagChange(s, change));
    },
    [current, run],
  );

  const occur = useCallback(
    async (before: Task, plan: OccurrencePlan) => {
      const snapshot = current();
      const positions = new Map(snapshot.positions);
      const homePositions = new Map(snapshot.homePositions);
      if (plan.clearPosition) {
        positions.delete(plan.task.id);
        homePositions.delete(plan.task.id);
      }
      const tasks = snapshot.tasks.map((t) => (t.id === plan.task.id ? plan.task : t));
      await run({ ...snapshot, tasks, positions, homePositions, completions: [...snapshot.completions, plan.record] }, (s) => writeOccurrence(s, before, plan));
    },
    [current, run],
  );

  const undoOccurrence = useCallback(
    async (currentTask: Task, plan: UndoPlan) => {
      const snapshot = current();
      const positions = new Map(snapshot.positions);
      const homePositions = new Map(snapshot.homePositions);
      const active = home ? homePositions : positions;
      if (plan.sortKey) active.set(plan.task.id, plan.sortKey);
      else active.delete(plan.task.id);
      const tasks = snapshot.tasks.map((t) => (t.id === plan.task.id ? plan.task : t));
      const completions = plan.markUndone
        ? snapshot.completions.map((c) => (c.id === plan.completionId ? { ...c, undoneAt: new Date().toISOString() } : c))
        : snapshot.completions.filter((c) => c.id !== plan.completionId);
      await run({ ...snapshot, tasks, positions, homePositions, completions }, (s) => writeUndoOccurrence(s, currentTask, plan, undefined, viewId));
    },
    [current, home, run, viewId],
  );

  const remove = useCallback(
    async (task: Task) => {
      const snapshot = current();
      const positions = new Map(snapshot.positions);
      const homePositions = new Map(snapshot.homePositions);
      positions.delete(task.id);
      homePositions.delete(task.id);
      await run({ ...snapshot, tasks: snapshot.tasks.filter((t) => t.id !== task.id), positions, homePositions }, (s) => deleteForever(s, task.id));
    },
    [current, run],
  );

  const assign = useCallback(
    async (task: Task, assigneeId: string | null) => {
      const snapshot = current();
      const householdId = snapshot.household.householdId;
      if (!householdId) throw new Error('No household');
      if (assigneeId == null && !task.householdId) return;
      const after = assignTask(task, householdId, assigneeId);
      const tasks = snapshot.tasks.map((t) => (t.id === task.id ? after : t));
      const positions = new Map(snapshot.positions);
      if (assigneeId && assigneeId === snapshot.household.memberId && !positions.has(task.id)) {
        const peers = tasks.filter((row) => onPersonalBoard(row, snapshot.household));
        for (const write of planNewTask(peers, positions, after, today)) positions.set(write.taskId, write.sortKey);
      }
      await run({ ...snapshot, tasks, positions }, (s) => writeAssignee(s, task.id, assigneeId, today));
    },
    [current, run],
  );

  const kid = useCallback(
    async (name: string) => {
      await run(current(), (s) => addKid(s, name));
    },
    [current, run],
  );

  const viewPositions = useCallback(() => {
    const snapshot = current();
    return home ? snapshot.homePositions : snapshot.positions;
  }, [current, home]);

  return useMemo(() => ({ change, add, subtask, taskTag, tagList, occur, undoOccurrence, remove, assign, kid, current, viewPositions, home }), [change, add, subtask, taskTag, tagList, occur, undoOccurrence, remove, assign, kid, current, viewPositions, home]);
}

export type TaskWrites = ReturnType<typeof useTaskWrites>;
