import type { Snapshot } from '@app/data';
import type { HouseholdViewer } from '@app/core';

export interface PendingWrite {
  id: number;
  before: Snapshot;
  after: Snapshot;
}

function emptyHousehold(): HouseholdViewer {
  return { userId: '', memberId: null, householdId: null, members: [] };
}

export function emptySnapshot(): Snapshot {
  return { tasks: [], positions: new Map(), homePositions: new Map(), tags: [], completions: [], activities: [], household: emptyHousehold() };
}

let lastLoaded: Snapshot | null = null;
let nextWriteId = 0;
const inflight: PendingWrite[] = [];

export function loadedSnapshot(): Snapshot | null {
  return lastLoaded;
}

export function rememberLoaded(snapshot: Snapshot): void {
  lastLoaded = snapshot;
}

export function displayedSnapshot(base: Snapshot | null = lastLoaded): Snapshot {
  return replayWrites(base ?? emptySnapshot(), inflight);
}

export function beginWrite(before: Snapshot, after: Snapshot): PendingWrite {
  const pending = { id: ++nextWriteId, before, after };
  inflight.push(pending);
  return pending;
}

export function finishWrite(pending: PendingWrite, saved: boolean): void {
  if (saved) lastLoaded = applyWriteDelta(lastLoaded ?? pending.before, pending.before, pending.after);
  const index = inflight.findIndex((item) => item.id === pending.id);
  if (index >= 0) inflight.splice(index, 1);
}

/** Drops in-memory board state so the next sign-in cannot reuse the previous account. */
export function resetBoardMemory(): void {
  lastLoaded = null;
  inflight.length = 0;
  nextWriteId = 0;
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function applyTasks(current: Snapshot['tasks'], before: Snapshot['tasks'], after: Snapshot['tasks']): Snapshot['tasks'] {
  const beforeById = new Map(before.map((task) => [task.id, task]));
  const afterById = new Map(after.map((task) => [task.id, task]));
  const next = current.filter((task) => afterById.has(task.id) || !beforeById.has(task.id));
  const seen = new Set(next.map((task) => task.id));
  for (const task of after) {
    const prior = beforeById.get(task.id);
    if (!prior) {
      if (!seen.has(task.id)) next.push(task);
      continue;
    }
    if (sameJson(prior, task)) continue;
    const index = next.findIndex((row) => row.id === task.id);
    if (index >= 0) next[index] = task;
    else next.push(task);
  }
  return next;
}

function applyPositions(current: Snapshot['positions'], before: Snapshot['positions'], after: Snapshot['positions']): Snapshot['positions'] {
  const next = new Map(current);
  for (const id of before.keys()) {
    if (!after.has(id)) next.delete(id);
  }
  for (const [id, key] of after) {
    if (before.get(id) !== key) next.set(id, key);
  }
  return next;
}

function applyById<T extends { id: string }>(current: readonly T[], before: readonly T[], after: readonly T[]): T[] {
  const beforeById = new Map(before.map((row) => [row.id, row]));
  const afterById = new Map(after.map((row) => [row.id, row]));
  const next = current.filter((row) => afterById.has(row.id) || !beforeById.has(row.id));
  const seen = new Set(next.map((row) => row.id));
  for (const row of after) {
    const prior = beforeById.get(row.id);
    if (!prior) {
      if (!seen.has(row.id)) next.push(row);
      continue;
    }
    if (sameJson(prior, row)) continue;
    const index = next.findIndex((item) => item.id === row.id);
    if (index >= 0) next[index] = row;
    else next.push(row);
  }
  return next;
}

/** Applies the change one write made, on top of whatever the board holds now. */
export function applyWriteDelta(current: Snapshot, before: Snapshot, after: Snapshot): Snapshot {
  return {
    tasks: applyTasks(current.tasks, before.tasks, after.tasks),
    positions: applyPositions(current.positions, before.positions, after.positions),
    homePositions: applyPositions(current.homePositions ?? new Map(), before.homePositions ?? new Map(), after.homePositions ?? new Map()),
    tags: applyById(current.tags, before.tags, after.tags),
    completions: applyById(current.completions, before.completions, after.completions),
    activities: applyById(current.activities, before.activities, after.activities),
    household: sameJson(before.household, after.household) ? current.household : after.household,
  };
}

/** Last loaded server snapshot, plus every write still in flight. */
export function replayWrites(base: Snapshot, writes: readonly PendingWrite[]): Snapshot {
  return writes.reduce((snapshot, write) => applyWriteDelta(snapshot, write.before, write.after), base);
}
