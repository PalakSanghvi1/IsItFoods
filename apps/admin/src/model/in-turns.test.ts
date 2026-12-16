import { describe, expect, it } from 'vitest';
import { everyPage, inTurns, NotWanted } from './in-turns.ts';

describe('everyPage', () => {
  const pages = (sizes: number[]) => {
    const asked: (string | null)[] = [];
    return {
      asked,
      load: async (after: string | null) => {
        asked.push(after);
        const page = asked.length;
        return {
          rows: Array.from({ length: sizes[page - 1]! }, (_, i) => `${page}.${i}`),
          next: page < sizes.length ? `000${page}` : null,
        };
      },
    };
  };

  it('reads on from where each page ended, saying how far it is', async () => {
    const { asked, load } = pages([2, 2, 1]);
    const soFar: number[] = [];
    const all = await everyPage(load, { loaded: (n) => soFar.push(n) });
    expect(all).toEqual(['1.0', '1.1', '2.0', '2.1', '3.0']);
    expect(asked).toEqual([null, '0001', '0002']);
    expect(soFar).toEqual([2, 4, 5]);
  });

  it('stops when it isn’t wanted, or would go round for ever', async () => {
    await expect(everyPage(pages([1, 1]).load, { stopped: () => true })).rejects.toThrow(NotWanted);
    await expect(everyPage(async () => ({ rows: [1], next: 'same' }))).rejects.toThrow(/wrong/);
  });
});

describe('inTurns', () => {
  it('pauses when a turn is over, and stops if it isn’t wanted then', async () => {
    let time = 0;
    let pauses = 0;
    const work = (stopped: () => boolean) =>
      inTurns(
        [1, 2, 3, 4, 5],
        (n) => {
          time += 10;
          return n * 2;
        },
        { now: () => time, pause: async () => void pauses++, stopped, turn: 15 },
      );
    expect(await work(() => false)).toEqual([2, 4, 6, 8, 10]);
    expect(pauses).toBe(2);
    await expect(work(() => true)).rejects.toThrow(NotWanted);
  });
});
