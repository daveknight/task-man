import { describe, expect, it } from 'vitest';
import type { Snapshot } from '@app/data';
import { applyWriteDelta, beginWrite, displayedSnapshot, finishWrite, rememberLoaded, replayWrites, resetBoardMemory } from '../../web/src/data/optimistic.ts';

const household = { userId: 'u', memberId: null, householdId: null, members: [] };

function task(id: string, title: string) {
  return { id, title, description: '', status: 'open' as const, flagged: false, startDate: null, hideUntil: null, dueDate: null };
}

function snap(titles: Record<string, string>): Snapshot {
  return {
    tasks: Object.entries(titles).map(([id, title]) => task(id, title)),
    positions: new Map(),
    homePositions: new Map(),
    tags: [],
    completions: [],
    activities: [],
    household,
  };
}

describe('optimistic rollback', () => {
  it('keeps a newer edit when an earlier write fails', () => {
    resetBoardMemory();
    const start = snap({ a: 'One', b: 'Two' });
    rememberLoaded(start);
    const first = beginWrite(start, snap({ a: 'One edited', b: 'Two' }));
    const secondBase = snap({ a: 'One edited', b: 'Two' });
    const second = beginWrite(secondBase, snap({ a: 'One edited', b: 'Two edited' }));
    finishWrite(first, false);
    const shown = displayedSnapshot(start);
    expect(shown.tasks.find((row) => row.id === 'a')?.title).toBe('One');
    expect(shown.tasks.find((row) => row.id === 'b')?.title).toBe('Two edited');
    finishWrite(second, true);
    resetBoardMemory();
  });

  it('replays only the writes still in flight', () => {
    const start = snap({ a: 'One', b: 'Two' });
    const afterFirst = snap({ a: 'One edited', b: 'Two' });
    const afterSecond = snap({ a: 'One edited', b: 'Two edited' });
    const shown = replayWrites(start, [{ id: 2, before: afterFirst, after: afterSecond }]);
    expect(shown.tasks.map((row) => row.title)).toEqual(['One', 'Two edited']);
    expect(applyWriteDelta(start, afterFirst, afterSecond).tasks.find((row) => row.id === 'b')?.title).toBe('Two edited');
  });
});
