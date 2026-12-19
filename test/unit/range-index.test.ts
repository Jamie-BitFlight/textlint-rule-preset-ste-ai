import { describe, expect, it } from 'vite-plus/test';
import { indexRanges, rangesNear } from '../../src/core/text.js';
import type { SourceRange } from '../../src/core/types.js';

/** The plain filter that `rangesNear` must match, in start order. */
const bruteForce = (ranges: readonly SourceRange[], start: number, end: number): SourceRange[] =>
  ranges.filter((r) => r.end > start && r.start < end).toSorted((x, y) => x.start - y.start);

describe('rangesNear', () => {
  it('returns every range that can overlap the window, with nested and disjoint ranges', () => {
    const ranges: SourceRange[] = [
      { start: 0, end: 100 },
      { start: 5, end: 8 },
      { start: 20, end: 30 },
      { start: 40, end: 41 },
      { start: 120, end: 130 },
    ];
    const index = indexRanges(ranges);
    for (const [start, end] of [
      [0, 10],
      [9, 19],
      [35, 50],
      [100, 120],
      [125, 200],
      [200, 300],
    ] as const) {
      expect(
        rangesNear(index, start, end).filter((r) => r.end > start),
        `${start}-${end}`,
      ).toEqual(bruteForce(ranges, start, end));
    }
  });

  it('matches the plain filter on random ranges', () => {
    let seed = 7;
    const next = (n: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % n;
    };
    for (let round = 0; round < 200; round += 1) {
      const ranges = Array.from({ length: next(20) }, () => {
        const start = next(500);
        return { start, end: start + 1 + next(80) };
      });
      const index = indexRanges(ranges);
      const start = next(550);
      const end = start + 1 + next(100);
      expect(rangesNear(index, start, end).filter((r) => r.end > start)).toEqual(
        bruteForce(ranges, start, end),
      );
    }
  });
});
