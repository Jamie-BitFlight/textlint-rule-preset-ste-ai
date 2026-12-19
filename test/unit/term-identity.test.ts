import { describe, expect, it } from 'vite-plus/test';
import { analyseDocument } from '../../src/core/document.js';
import {
  buildClaimingTermScanner,
  buildTermTable,
  findTerm,
  sameTermSpan,
  termIdentity,
} from '../../src/deterministic/helpers.js';

/**
 * `termIdentity` is the one definition of "the same term" that the vocabulary rules use (#203). The
 * regex matcher, `termPattern`, stays the source of truth: `sameTermSpan` is that matcher anchored
 * at both ends. These tests prove that the key and the matcher agree, and that every stage of
 * `buildTermTable` follows the key.
 */

/** mulberry32: a seeded 32-bit generator. `Math.imul` keeps every step exact. */
function seededRandom(initial: number): () => number {
  let seed = initial;
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function pick<T>(random: () => number, items: readonly T[]): T {
  const item = items[Math.floor(random() * items.length)];
  if (item === undefined) throw new Error('pick from an empty list');
  return item;
}

/** Code points that have a case mapping, or a Unicode property that says they take part in case. */
function casedCodePoints(): string[] {
  const cased = /[\p{Cased}\p{Changes_When_Casemapped}\p{Changes_When_Casefolded}]/u;
  const out: string[] = [];
  for (let codePoint = 0; codePoint <= 0x10_ffff; codePoint += 1) {
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) continue;
    const char = String.fromCodePoint(codePoint);
    if (cased.test(char) || char.toLowerCase() !== char || char.toUpperCase() !== char) {
      out.push(char);
    }
  }
  return out;
}

const escapeChar = (char: string) => char.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');

describe('termIdentity equals the matcher on single code points', () => {
  it('agrees with the `/iu` matcher on every pair of cased code points', () => {
    const cased = casedCodePoints();
    const all = cased.join('');
    const identities = cased.map(termIdentity);
    let equalPairs = 0;
    const mismatches: string[] = [];
    for (const [index, char] of cased.entries()) {
      // One scan of all cased code points finds every code point the matcher equates with `char`.
      const equated = new Set(all.match(new RegExp(escapeChar(char), 'giu')));
      for (const [otherIndex, other] of cased.entries()) {
        const matcher = equated.has(other);
        if (matcher) equalPairs += 1;
        if (matcher !== (identities[index] === identities[otherIndex]) && mismatches.length < 10) {
          mismatches.push(
            `U+${char.codePointAt(0)?.toString(16)} U+${other.codePointAt(0)?.toString(16)}`,
          );
        }
      }
    }
    expect(mismatches).toEqual([]);
    // Each code point equals itself, and the case pairs add more.
    expect(equalPairs).toBeGreaterThan(cased.length * 1.5);
  });

  it('leaves every other code point alone, and the matcher equates it with no cased code point', () => {
    const cased = casedCodePoints();
    const casedSet = new Set(cased);
    const anyCased = new RegExp(`^[${cased.map(escapeChar).join('')}]$`, 'iu');
    const wrong: string[] = [];
    for (let codePoint = 0; codePoint <= 0x10_ffff; codePoint += 1) {
      if (codePoint >= 0xd800 && codePoint <= 0xdfff) continue;
      const char = String.fromCodePoint(codePoint);
      if (casedSet.has(char) || /\s/u.test(char)) continue;
      if (anyCased.test(char) || termIdentity(char) !== char) {
        if (wrong.length < 10) wrong.push(`U+${codePoint.toString(16)}`);
      }
    }
    expect(wrong).toEqual([]);
  });
});

/** Groups of code points that the matcher equates, and spellings it keeps apart from them. */
const CLASSES: readonly (readonly string[])[] = [
  ['a', 'A'],
  ['s', 'S', '\u017f'],
  ['k', 'K', '\u212a'],
  ['\u00df', '\u1e9e'],
  ['i', 'I'],
  ['\u0131'],
  ['\u0130'],
  ['\u03c3', '\u03a3', '\u03c2'],
  ['\u03b8', '\u0398', '\u03d1', '\u03f4'],
  ['\u0390', '\u1fd3'],
  ['\ufb05', '\ufb06'],
  ['\u01c4', '\u01c5', '\u01c6'],
  ['t', 'T'],
];
/** A near miss for a code point: it looks alike, but the matcher does not equate it. */
const NEAR_MISS: Readonly<Record<string, string>> = {
  '\u00df': 'ss',
  '\u1e9e': 'SS',
  i: '\u0131',
  I: '\u0130',
  '\u0131': 'i',
  '\u0130': 'i',
  a: '\uff41',
  A: '\uff21',
  s: 'ss',
  '\u03c3': '\u03b8',
  '\ufb06': 'st',
};
/** Whitespace runs: ASCII, no-break, ideographic and the byte-order mark all match `\s`. */
const RUNS = [' ', '  ', '\t', '\n', ' \t ', '\u00a0', '\u3000', '\ufeff'];
const EDGES = ['', '', ' ', '\t\n', '\u00a0 '];

interface Pair {
  readonly a: string;
  readonly b: string;
}

/**
 * Generate a term and a variant of it. The variant swaps each code point for a random member of its
 * class, and sometimes for a near miss. It uses its own whitespace runs, leading and trailing, and
 * sometimes drops the space between two words.
 */
function generatePair(random: () => number): Pair {
  const words = Array.from({ length: 1 + Math.floor(random() * 3) }, () =>
    Array.from({ length: 1 + Math.floor(random() * 3) }, () => pick(random, CLASSES)),
  );
  const spell = (variant: boolean) =>
    words.map((word) =>
      word
        .map((members) => {
          const char = pick(random, members);
          const miss = NEAR_MISS[char];
          return variant && miss !== undefined && random() < 0.15 ? miss : char;
        })
        .join(''),
    );
  const join = (parts: string[], variant: boolean) =>
    parts.reduce(
      (term, part, index) =>
        index === 0
          ? part
          : `${term}${variant && random() < 0.05 ? '' : pick(random, RUNS)}${part}`,
      '',
    );
  return {
    a: `${pick(random, EDGES)}${join(spell(false), false)}${pick(random, EDGES)}`,
    b: `${pick(random, EDGES)}${join(spell(true), true)}${pick(random, EDGES)}`,
  };
}

function generatedPairs(seed: number, count: number): { pair: Pair; equal: boolean }[] {
  const random = seededRandom(seed);
  return Array.from({ length: count }, () => {
    const pair = generatePair(random);
    return { pair, equal: sameTermSpan(pair.a, pair.b) };
  });
}

/**
 * The share of pairs that the matcher equates. A generated set must hold many pairs of each kind, so
 * that no check below is vacuous.
 */
const equalShare = (pairs: readonly { equal: boolean }[]) =>
  pairs.filter((p) => p.equal).length / pairs.length;

describe('termIdentity equals the matcher on generated terms', () => {
  it('gives two terms one key exactly when `sameTermSpan` equates them', () => {
    const pairs = generatedPairs(0x7e_a2_03, 4_000);
    expect(equalShare(pairs)).toBeGreaterThan(0.25);
    expect(equalShare(pairs)).toBeLessThan(0.9);
    for (const { pair, equal } of pairs) {
      expect(termIdentity(pair.a) === termIdentity(pair.b), JSON.stringify(pair)).toBe(equal);
      expect(sameTermSpan(pair.b, pair.a), JSON.stringify(pair)).toBe(equal);
    }
  });
});

interface Row {
  readonly term: string;
  readonly value: string;
}

function table(pack: readonly Row[], additional: readonly Row[], allow: readonly string[] = []) {
  return buildTermTable<Row>({
    ruleId: 'test-rule',
    pack,
    additional,
    allow,
    termOf: (row) => row.term,
    sameValue: (x, y) => x.value === y.value,
  });
}

/** The first sentence of a plain-text document. */
function sentenceOf(text: string) {
  const sentence = analyseDocument({ id: 't', format: 'text', text }).sentences[0];
  if (sentence === undefined) throw new Error('expected a sentence');
  return sentence;
}

describe('every stage of buildTermTable treats a pair the matcher equates as one term', () => {
  const pairs = generatedPairs(0x20_3b, 400);

  it('generates pairs of both kinds', () => {
    expect(equalShare(pairs)).toBeGreaterThan(0.25);
    expect(equalShare(pairs)).toBeLessThan(0.9);
  });

  it.each([
    ['allow', ({ a, b }: Pair) => table([{ term: a, value: 'p' }], [], [b]).entries.length === 0],
    [
      'the conflict check',
      ({ a, b }: Pair) =>
        table(
          [],
          [
            { term: a, value: 'x' },
            { term: b, value: 'y' },
          ],
        ).conflicts.length === 1,
    ],
    [
      'the shadow split',
      ({ a, b }: Pair) =>
        table([{ term: a, value: 'p' }], [{ term: b, value: 'q' }]).notices.length === 1,
    ],
    [
      'precedence',
      ({ a, b }: Pair) => {
        const entries = table([{ term: a, value: 'p' }], [{ term: b, value: 'p' }]).entries;
        return entries.length === 1 && entries[0]?.term === a;
      },
    ],
  ])('%s', (_stage, sameTerm) => {
    for (const { pair, equal } of pairs) expect(sameTerm(pair), JSON.stringify(pair)).toBe(equal);
  });

  it('the scanner', () => {
    for (const { pair, equal } of pairs) {
      if (!equal) continue;
      // The pack term as it appears in prose: one space for each whitespace run.
      const sentence = sentenceOf(`Say ${pair.a.trim().replace(/\s+/g, ' ')} now.`);
      const ranges = (term: string) => findTerm(sentence, term).map((match) => match.range);
      // The matcher claims the same span for both terms.
      expect(ranges(pair.b), JSON.stringify(pair)).toEqual(ranges(pair.a));
      expect(ranges(pair.a), JSON.stringify(pair)).toHaveLength(1);
      // The table gives the scanner one term, so the span goes to the pack's entry.
      const entries = table([{ term: pair.a, value: 'p' }], [{ term: pair.b, value: 'q' }]).entries;
      const matches = buildClaimingTermScanner(entries.map((row) => row.term))(sentence);
      expect(
        matches.map((match) => entries[match.termIndex]?.value),
        JSON.stringify(pair),
      ).toEqual(['p']);
    }
  });
});
