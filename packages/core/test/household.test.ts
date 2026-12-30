import { describe, expect, it } from 'vitest';
import {
  assignTask,
  checkTagName,
  householdTag,
  onCompletedLog,
  onHomeTodos,
  onPersonalBoard,
  planOccurrence,
  shareTask,
  takeTask,
  unshareTask,
  type HouseholdMember,
  type HouseholdViewer,
  type Task,
} from '../src/index.ts';

const HOUSEHOLD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DAVE: HouseholdMember = { id: 'm-dave', householdId: HOUSEHOLD, userId: 'u-dave', displayName: 'Dave' };
const WIFE: HouseholdMember = { id: 'm-wife', householdId: HOUSEHOLD, userId: 'u-wife', displayName: 'Wife' };
const KID: HouseholdMember = { id: 'm-kid', householdId: HOUSEHOLD, userId: null, displayName: 'Kid' };

const dave: HouseholdViewer = { userId: 'u-dave', memberId: DAVE.id, householdId: HOUSEHOLD, members: [DAVE, WIFE, KID] };
const wife: HouseholdViewer = { userId: 'u-wife', memberId: WIFE.id, householdId: HOUSEHOLD, members: [DAVE, WIFE, KID] };

function task(fields: Partial<Task> = {}): Task {
  return { id: 't1', title: 'Dishes', status: 'open', ownerId: 'u-dave', ...fields };
}

describe('household sharing', () => {
  it('keeps an unshared task on its owner board only', () => {
    const personal = task();
    expect(onPersonalBoard(personal, dave)).toBe(true);
    expect(onPersonalBoard(personal, wife)).toBe(false);
  });

  it('keeps an unclaimed household task off every personal board', () => {
    const shared = shareTask(task(), HOUSEHOLD);
    expect(shared.householdId).toBe(HOUSEHOLD);
    expect(shared.tags).toEqual([householdTag(HOUSEHOLD)]);
    expect(onPersonalBoard(shared, dave)).toBe(false);
    expect(onPersonalBoard(shared, wife)).toBe(false);
  });

  it('puts an assigned household task on that login board', () => {
    const taken = assignTask(task(), HOUSEHOLD, WIFE.id);
    expect(taken.householdId).toBe(HOUSEHOLD);
    expect(taken.assigneeId).toBe(WIFE.id);
    expect(onPersonalBoard(taken, wife)).toBe(true);
    expect(onPersonalBoard(taken, dave)).toBe(false);
  });

  it('keeps a task assigned to a kid off every login board', () => {
    const chores = assignTask(task(), HOUSEHOLD, KID.id);
    expect(onPersonalBoard(chores, dave)).toBe(false);
    expect(onPersonalBoard(chores, wife)).toBe(false);
  });

  it('clears the assignee when the Household tag comes off', () => {
    const taken = assignTask(task(), HOUSEHOLD, DAVE.id);
    const personal = unshareTask(taken);
    expect(personal.householdId).toBeNull();
    expect(personal.assigneeId).toBeNull();
    expect(onPersonalBoard(personal, dave)).toBe(true);
  });

  it('reserves the Household tag name', () => {
    expect(checkTagName('Household', []).ok).toBe(false);
    expect(checkTagName('household', []).ok).toBe(false);
  });

  it('leaves the next repeating household occurrence unclaimed', () => {
    const repeating = assignTask(
      task({ dueDate: '2026-11-18', repeat: { mode: 'schedule', freq: 'weekly', interval: 1 } }),
      HOUSEHOLD,
      DAVE.id,
    );
    const plan = planOccurrence({
      id: 'c1',
      task: repeating,
      kind: 'done',
      on: '2026-11-18',
      now: '2026-11-18T18:00:00.000Z',
      historyCount: 0,
      sortKey: 'a0',
    });
    expect(plan.outcome).toBe('advance');
    expect(plan.task.householdId).toBe(HOUSEHOLD);
    expect(plan.task.assigneeId).toBeNull();
    expect(plan.record.snapshot.assigneeId).toBe(DAVE.id);
    expect(plan.task.expiresAfterDue).toBe(true);
  });

  it('lists household tasks on Home todos, claimed or not', () => {
    expect(onHomeTodos(shareTask(task(), HOUSEHOLD))).toBe(true);
    expect(onHomeTodos(assignTask(task(), HOUSEHOLD, DAVE.id))).toBe(true);
    expect(onHomeTodos(task())).toBe(false);
  });

  it('Take assigns the signed-in member and keeps the Household tag', () => {
    const taken = takeTask(shareTask(task(), HOUSEHOLD), HOUSEHOLD, DAVE.id);
    expect(taken.assigneeId).toBe(DAVE.id);
    expect(taken.householdId).toBe(HOUSEHOLD);
    expect(onPersonalBoard(taken, dave)).toBe(true);
    expect(onHomeTodos(taken)).toBe(true);
  });

  it('keeps an unclaimed household task on the completed log so a pass can show as Expired', () => {
    const shared = shareTask(task({ dueDate: '2026-11-18', repeat: { mode: 'schedule', freq: 'weekly', interval: 1 } }), HOUSEHOLD);
    expect(onCompletedLog(shared, dave)).toBe(true);
    expect(onPersonalBoard(shared, dave)).toBe(false);
  });

  it('turns on Expires after due date for an unclaimed repeating household task', () => {
    const repeating = shareTask(task({ dueDate: '2026-11-18', repeat: { mode: 'schedule', freq: 'weekly', interval: 1 } }), HOUSEHOLD);
    expect(repeating.expiresAfterDue).toBe(true);
    const claimed = assignTask(repeating, HOUSEHOLD, DAVE.id);
    expect(claimed.expiresAfterDue).toBe(true);
    const once = shareTask(task({ dueDate: '2026-11-18' }), HOUSEHOLD);
    expect(once.expiresAfterDue).toBeFalsy();
  });
});
