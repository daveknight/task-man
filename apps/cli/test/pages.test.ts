import { describe, expect, it } from 'vitest';
import { PAGE, selectAllPages } from '@app/data';

describe('selectAllPages', () => {
  it('reads every page until a short one, past the 1000-row cap', async () => {
    const rows = await selectAllPages('select things', async (from, to) => {
      const data = Array.from({ length: Math.max(0, Math.min(PAGE + 5, to + 1) - from) }, (_, i) => from + i);
      return { data, error: null };
    });
    expect(rows).toHaveLength(PAGE + 5);
    expect(rows.at(-1)).toBe(PAGE + 4);
  });

  it('fails visibly when a page cannot be read', async () => {
    await expect(
      selectAllPages('select things', async (from) => (from === 0 ? { data: Array.from({ length: PAGE }, (_, i) => i), error: null } : { data: null, error: { message: 'boom' } })),
    ).rejects.toThrow('select things: boom');
  });
});
