import type { SourceRange } from './types.js';

/**
 * Abbreviations that never end a sentence, because a name always follows them (`Dr. Smith`). The
 * list keeps parity with the prepositive titles of the former `sentence-splitter` English list.
 */
const PREPOSITIVE_ABBREVIATIONS: ReadonlySet<string> = new Set([
  'adm.',
  'brig.',
  'capt.',
  'cmdr.',
  'col.',
  'cpl.',
  'det.',
  'dr.',
  'drs.',
  'gen.',
  'gov.',
  'lt.',
  'maj.',
  'messrs.',
  'mr.',
  'mrs.',
  'ms.',
  'mt.',
  'prof.',
  'rep.',
  'reps.',
  'rev.',
  'sen.',
  'sens.',
  'sgt.',
  'st.',
  'supt.',
  'vs.',
]);

/**
 * Abbreviations that end a sentence only when the next word starts with a capital letter. This
 * matches the former `sentence-splitter` rule: `Acme Inc. supplies` is one sentence, and
 * `made by Acme Inc. Close the valve.` is two.
 */
const ABBREVIATIONS: ReadonlySet<string> = new Set([
  // Technical writing.
  'e.g.',
  'i.e.',
  'cf.',
  'etc.',
  'approx.',
  'max.',
  'min.',
  'ref.',
  'fig.',
  'figs.',
  'eq.',
  'sec.',
  'ch.',
  'vol.',
  'no.',
  'nos.',
  'pp.',
  'p.',
  'std.',
  'tbl.',
  'para.',
  'art.',
  'incl.',
  'excl.',
  'dept.',
  'univ.',
  'ext.',
  // Companies and name suffixes.
  'inc.',
  'ltd.',
  'co.',
  'corp.',
  'bros.',
  'assn.',
  'mfg.',
  'jr.',
  'sr.',
  'esq.',
  // Months.
  'jan.',
  'feb.',
  'mar.',
  'apr.',
  'jun.',
  'jul.',
  'aug.',
  'sep.',
  'sept.',
  'oct.',
  'nov.',
  'dec.',
]);

const LONGEST_ABBREVIATION = Math.max(
  ...[...PREPOSITIVE_ABBREVIATIONS, ...ABBREVIATIONS].map((abbreviation) => abbreviation.length),
);

/** The first character of the next word after `index`, or `undefined` at the end of the text. */
function nextWordStart(text: string, index: number): string | undefined {
  const match = /^[\s'"‘“([{]*(\S)/u.exec(text.slice(index, index + 64));
  return match?.[1];
}

function isCapital(char: string | undefined): boolean {
  return char !== undefined && /\p{Lu}/u.test(char);
}

/** The abbreviation that ends at `periodIndex`, in lower case, or `undefined`. */
function abbreviationAt(text: string, periodIndex: number, sentenceStart: number) {
  for (let length = 2; length <= LONGEST_ABBREVIATION; length += 1) {
    const abbreviationStart = periodIndex + 1 - length;
    if (abbreviationStart < sentenceStart) break;
    const before = text[abbreviationStart - 1];
    if (before !== undefined && !/[\s([{"'’‘“]/u.test(before)) continue;
    const candidate = text.slice(abbreviationStart, periodIndex + 1).toLowerCase();
    if (PREPOSITIVE_ABBREVIATIONS.has(candidate) || ABBREVIATIONS.has(candidate)) return candidate;
  }
  return undefined;
}

function isAbbreviation(text: string, periodIndex: number, sentenceStart: number): boolean {
  const nextIsCapital = isCapital(nextWordStart(text, periodIndex + 1));
  const abbreviation = abbreviationAt(text, periodIndex, sentenceStart);
  if (abbreviation !== undefined) {
    return PREPOSITIVE_ABBREVIATIONS.has(abbreviation) || !nextIsCapital;
  }

  const prefix = text.slice(sentenceStart, periodIndex + 1);
  const initialism = /(?:^|\s)((?:[a-z]\.){1,4})$/iu.exec(prefix);
  if (initialism === null) return false;
  const initials = initialism[1]?.match(/[a-z]\./giu)?.length ?? 0;
  const beforeAcronym = prefix.slice(0, initialism.index).trim();
  if (initials === 1) {
    // A single initial before a capitalised word is part of a name only after another capitalised
    // word (`Benjamin D. Lee`). After a lower-case word it ends the sentence (`Press key A. Then`).
    if (!nextIsCapital) return true;
    const previousWord = /(\S+)$/u.exec(beforeAcronym)?.[1];
    return previousWord === undefined || isCapital(previousWord.replace(/^\P{L}+/u, '')[0]);
  }

  // A dotted acronym near the start usually modifies the next noun (`The U.S. Department`).
  // Later in a sentence it is more likely sentence-final (`It applies in the U.S. Restart.`).
  const priorTokens = beforeAcronym.length === 0 ? 0 : beforeAcronym.split(/\s+/u).length;
  return priorTokens <= 1;
}

function pushTrimmed(out: SourceRange[], text: string, start: number, end: number, offset: number) {
  while (start < end && /\s/u.test(text[start] ?? '')) start += 1;
  while (end > start && /\s/u.test(text[end - 1] ?? '')) end -= 1;
  if (end > start) out.push({ start: offset + start, end: offset + end });
}

/**
 * Split masked prose in one linear pass. This intentionally favours speed and stable offsets over
 * exhaustive natural-language sentence-boundary disambiguation.
 */
export function segmentSentences(text: string, offset = 0): SourceRange[] {
  const out: SourceRange[] = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char !== '.' && char !== '!' && char !== '?') continue;
    if (char === '.' && isAbbreviation(text, index, start)) continue;
    let end = index + 1;
    while (/['’”"\])}]/u.test(text[end] ?? '')) end += 1;
    const next = text[end];
    if (next !== undefined && !/\s/u.test(next)) continue;
    pushTrimmed(out, text, start, end, offset);
    start = end;
    index = end - 1;
  }
  pushTrimmed(out, text, start, text.length, offset);
  return out;
}
