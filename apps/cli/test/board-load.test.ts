import { describe, expect, it } from 'vitest';
import { loadBoardData, type Scope, type Snapshot } from '@app/data';

const scope = { db: {}, userId: 'user' } as unknown as Scope;
const snapshot = { tasks: [] } as unknown as Snapshot;

describe('loadBoardData', () => {
  it('does not read the board after a failed pass write', async () => {
    let loaded = 0;
    await expect(
      loadBoardData(scope, '2026-11-19', true, {
        drainFileDeletions: async () => {},
        applyDuePasses: async () => {
          throw new Error('pass write failed');
        },
        loadSnapshot: async () => {
          loaded += 1;
          return snapshot;
        },
      }),
    ).rejects.toThrow(/pass write failed/);
    expect(loaded).toBe(0);
  });

  it('still loads when draining queued files fails', async () => {
    const loaded = await loadBoardData(scope, '2026-11-19', true, {
      drainFileDeletions: async () => {
        throw new Error('storage down');
      },
      applyDuePasses: async () => 0,
      loadSnapshot: async () => snapshot,
    });
    expect(loaded).toBe(snapshot);
  });
});
