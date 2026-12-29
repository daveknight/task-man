import { tagKey } from './tags.ts';
import type { Tag, Task } from './types.ts';

/** The reserved tag that shares a task with the household. */
export const HOUSEHOLD_TAG_NAME = 'Household';

/** One person the household can name. Adults have a login; kids do not. */
export interface HouseholdMember {
  id: string;
  householdId: string;
  /** Empty for a kid with no login. */
  userId: string | null;
  displayName: string;
}

/** Who is looking at the board. */
export interface HouseholdViewer {
  userId: string;
  memberId: string | null;
  householdId: string | null;
  members: readonly HouseholdMember[];
}

export function isHouseholdTagName(name: string): boolean {
  return tagKey(name) === tagKey(HOUSEHOLD_TAG_NAME);
}

/** The Household tag for this household. Its id is the household id, so it never collides with a personal tag. */
export function householdTag(householdId: string): Tag {
  return { id: householdId, name: HOUSEHOLD_TAG_NAME };
}

export function isHouseholdTag(tag: Pick<Tag, 'id' | 'name'>, householdId: string | null | undefined): boolean {
  return !!householdId && (tag.id === householdId || isHouseholdTagName(tag.name));
}

/** The Household tag is what shares a task. */
export function isShared(task: Pick<Task, 'householdId'>): boolean {
  return !!task.householdId;
}

export function assigneeOf(task: Pick<Task, 'assigneeId'>, members: readonly HouseholdMember[]): HouseholdMember | undefined {
  if (!task.assigneeId) return undefined;
  return members.find((member) => member.id === task.assigneeId);
}

/**
 * A personal board shows the owner's unshared tasks, and shared tasks assigned to this login.
 * An unclaimed shared task, or one assigned to a kid, stays off every personal board.
 */
export function onPersonalBoard(task: Pick<Task, 'ownerId' | 'householdId' | 'assigneeId'>, viewer: HouseholdViewer): boolean {
  if (!task.householdId) return !task.ownerId || task.ownerId === viewer.userId;
  const assignee = assigneeOf(task, viewer.members);
  return !!assignee?.userId && assignee.userId === viewer.userId;
}

/** Recently deleted: own unshared tasks, and every shared task this household can restore. */
export function onPersonalTrash(task: Pick<Task, 'ownerId' | 'householdId'>, viewer: HouseholdViewer): boolean {
  if (!task.householdId) return !task.ownerId || task.ownerId === viewer.userId;
  return task.householdId === viewer.householdId;
}

/** Puts the Household tag on, which shares the task. */
export function shareTask<T extends Task>(task: T, householdId: string): T {
  const tag = householdTag(householdId);
  const tags = task.tags ?? [];
  return {
    ...task,
    householdId,
    tags: tags.some((item) => item.id === tag.id) ? tags : [...tags, tag],
  };
}

/** Takes the Household tag off. The task is personal again, and the assignee is cleared. */
export function unshareTask<T extends Task>(task: T): T {
  return {
    ...task,
    householdId: null,
    assigneeId: null,
    tags: (task.tags ?? []).filter((tag) => !isHouseholdTagName(tag.name) && tag.id !== task.householdId),
  };
}

/**
 * Assigns a household member. Assigning shares the task. `null` leaves it unclaimed
 * and still shared. The task stays on the household; it lands on that person's board
 * when they have a login.
 */
export function assignTask<T extends Task>(task: T, householdId: string, assigneeId: string | null): T {
  return { ...shareTask(task, householdId), assigneeId };
}

/** After a repeating household occurrence finishes, the next one is unclaimed. */
export function unclaimNextOccurrence<T extends Task>(task: T): T {
  if (!task.householdId) return task;
  return { ...task, assigneeId: null };
}

export function findMemberByName(members: readonly HouseholdMember[], name: string): HouseholdMember | undefined {
  const key = name.trim().toLowerCase();
  if (!key) return undefined;
  const exact = members.filter((member) => member.displayName.toLowerCase() === key);
  if (exact.length === 1) return exact[0];
  const prefix = members.filter((member) => member.displayName.toLowerCase().startsWith(key));
  return prefix.length === 1 ? prefix[0] : undefined;
}
