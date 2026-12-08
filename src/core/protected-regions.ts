import { analyseRegexSafety } from './regex-safety.js';
import { MASK_CHAR, maskRanges, mergeRanges } from './text.js';
import type { DocumentFormat, ProtectedRegion, ProtectedRegionKind, SourceRange } from './types.js';

export interface ProtectedRegionOptions {
  readonly format: DocumentFormat;
  /**
   * Project terminology that must be treated as a literal name rather than ordinary prose.
   * Matched case-sensitively on word boundaries. Supplied by the rule pack or user config.
   */
  readonly approvedTerms: readonly string[];
  /** Additional user-supplied regular expressions, each protected as `identifier`. */
  readonly extraPatterns: readonly string[];
  /**
   * Fenced code block languages whose body is read as prose. Matched case-insensitively against the
   * first word of the fence's info string. `*` matches every fence, including one with no
   * language. Only the fence lines stay protected for a matching block.
   */
  readonly scanCodeBlockLanguages: readonly string[];
  /**
   * The ranges of fenced code to protect, found by a real Markdown parser. `src/analysis/analyse.ts`
   * supplies them from `fencedCodeProtection` in `src/reader/markdown-reader.ts`, so protection agrees
   * with the reader. Without them, the fenced-code pass falls back to its own line scan.
   */
  readonly fencedCode?: readonly SourceRange[];
}

export const defaultProtectedRegionOptions: ProtectedRegionOptions = {
  format: 'markdown',
  approvedTerms: [],
  extraPatterns: [],
  scanCodeBlockLanguages: [],
};

interface Pass {
  readonly kind: ProtectedRegionKind;
  readonly opaque: boolean;
  readonly note: string;
  /**
   * Runs against the progressively-masked text so a pattern can never match inside code.
   *
   * `priorRegions` accumulates every region produced by passes that ran earlier in this same
   * `extractProtectedRegions` call (in the same pass array), so a pass placed late in the order
   * can corroborate a bare token against naming decisions earlier passes already made. Optional
   * so the many existing `find` implementations and `regexPass`-closure call sites that only ever
   * supply the first three arguments keep type-checking unmodified; `extractProtectedRegions`
   * always supplies it.
   */
  readonly find: (
    masked: string,
    raw: string,
    options: ProtectedRegionOptions,
    priorRegions?: readonly ProtectedRegion[],
  ) => SourceRange[];
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function regexPass(re: RegExp, group = 0): Pass['find'] {
  return (masked) => {
    const out: SourceRange[] = [];
    const rx = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
    for (const m of masked.matchAll(rx)) {
      const whole = m[0];
      if (group === 0) {
        out.push({ start: m.index, end: m.index + whole.length });
        continue;
      }
      const captured = m[group];
      if (captured === undefined || captured.length === 0) continue;
      const rel = whole.indexOf(captured);
      if (rel < 0) continue;
      out.push({ start: m.index + rel, end: m.index + rel + captured.length });
    }
    return out;
  };
}

function containsMask(text: string): boolean {
  return text.includes(MASK_CHAR);
}

// ---------------------------------------------------------------------------
// Operator-supplied pattern screening
// ---------------------------------------------------------------------------

/**
 * Longest accepted `extraPatterns` source, in characters.
 *
 * A protected pattern describes the shape of an identifier — a part number, a document code — so
 * 200 characters is far more than any such shape needs. The bound exists so that a pathological
 * source cannot reach the engine at all, independently of the shape checks below.
 */
export const MAX_PROTECTED_PATTERN_LENGTH = 200;

/** Why a `extraPatterns` entry was refused. Reported verbatim in the run notice's `detail`. */
export type ProtectedPatternRejectionReason =
  /** `new RegExp(source, 'gu')` threw: the source is not a valid regular expression. */
  | 'invalid-syntax'
  /** The source is longer than {@link MAX_PROTECTED_PATTERN_LENGTH}. */
  | 'source-too-long'
  /** Community ReDoS analysis found super-linear backtracking beyond the accepted baseline. */
  | 'unsafe-complexity'
  /** Community ReDoS analysis could not determine whether the source is safe. */
  | 'analysis-inconclusive'
  /**
   * Every possible match is zero-length, e.g. `^` or `(?=PN)` alone: `extraPatternPass` discards a
   * zero-length match (there is no span to protect), so a pattern that can never produce anything
   * else protects nothing — silently, unlike every other refusal here, since it is neither invalid
   * syntax nor a complexity risk.
   */
  | 'matches-only-empty';

export interface ProtectedPatternRejection {
  /** The offending source, exactly as configured. */
  readonly source: string;
  readonly reason: ProtectedPatternRejectionReason;
  /** One sentence naming the defect, suitable for a user-facing message. */
  readonly explanation: string;
}

export interface ScreenedProtectedPatterns {
  /** Sources that compiled and passed the complexity screen, in configured order. */
  readonly accepted: readonly string[];
  /** Sources that were refused, in configured order. Never silently dropped by the caller. */
  readonly rejected: readonly ProtectedPatternRejection[];
}

/**
 * Split configured `extraPatterns` into the ones that may run and the ones that must be reported.
 *
 * Both defects this addresses are invisible by construction, which is why nothing here returns a
 * bare filtered list: a pattern that does not run means the literals it named are matched as
 * ordinary prose by every vocabulary rule *and* are no longer masked out of the passages sent to
 * the semantic service. The caller owes the operator a notice for every entry in `rejected`;
 * {@link ../analysis/analyse.ts} emits `invalid-protected-pattern` at `error` level.
 */
export function screenExtraPatterns(sources: readonly string[]): ScreenedProtectedPatterns {
  const accepted: string[] = [];
  const rejected: ProtectedPatternRejection[] = [];

  for (const source of sources) {
    if (source.length > MAX_PROTECTED_PATTERN_LENGTH) {
      rejected.push({
        source,
        reason: 'source-too-long',
        explanation:
          `the source is ${String(source.length)} characters, over the ` +
          `${String(MAX_PROTECTED_PATTERN_LENGTH)}-character limit for a protected pattern`,
      });
      continue;
    }
    try {
      // Compiling is the check. The compiled instance is discarded because each consumer needs its
      // own — a shared global regex carries `lastIndex` between documents.
      RegExp(source, 'gu');
    } catch (error) {
      rejected.push({
        source,
        reason: 'invalid-syntax',
        explanation: `it is not a valid regular expression (${
          error instanceof Error ? error.message : String(error)
        })`,
      });
      continue;
    }
    const safety = analyseRegexSafety(source);
    if (safety.status === 'inconclusive') {
      rejected.push({
        source,
        reason: 'analysis-inconclusive',
        explanation: safety.explanation,
      });
      continue;
    }
    if (safety.status === 'vulnerable') {
      rejected.push({
        source,
        reason: 'unsafe-complexity',
        explanation: safety.explanation,
      });
      continue;
    }
    if (safety.matchesOnlyEmpty) {
      rejected.push({
        source,
        reason: 'matches-only-empty',
        explanation: 'every possible match is zero-length, so it can never protect a span of text',
      });
      continue;
    }
    accepted.push(source);
  }

  return { accepted, rejected };
}

// ---------------------------------------------------------------------------
// Individual passes, in application order.
// ---------------------------------------------------------------------------

/** YAML/TOML front matter, only at offset 0. */
const frontMatterPass: Pass = {
  kind: 'front-matter',
  opaque: true,
  note: 'Front matter is metadata, not prose.',
  find: (masked) => {
    const m = /^(---|\+\+\+)\r?\n[\s\S]*?\r?\n\1[ \t]*(?:\r?\n|$)/.exec(masked);
    return m ? [{ start: 0, end: m[0].length }] : [];
  },
};

/**
 * Fenced code blocks. The fence lines are protected together with the content so that a
 * language tag is never read as prose.
 */
/** Whether a fence's info string names a language listed in `languages`. */
export function fenceLanguageIsScanned(infoString: string, languages: readonly string[]): boolean {
  if (languages.length === 0) return false;
  const language = (infoString.trim().split(/[\s{]/)[0] ?? '').toLowerCase();
  return languages.some((entry) => entry === '*' || entry.toLowerCase() === language);
}

/**
 * Find where a fence ends, in one walk over the lines after its opening line. The fence ends at its
 * closing line. Inside a blockquote, it also ends at the first line with fewer `>` markers, which
 * ends the blockquote. A fence indented by 4 or more columns is inside a list item. It also ends at
 * the first non-blank line with less indentation, which ends the list item.
 */
function findFenceEnd(
  text: string,
  from: number,
  depth: number,
  indent: number,
  closeLine: RegExp,
): { readonly closeStart: number; readonly end: number } {
  const quoted = new RegExp(`^(?:[ \\t]{0,3}>[ \\t]?){${depth}}`);
  let lineStart = from;
  while (lineStart < text.length) {
    const newline = text.indexOf('\n', lineStart);
    const lineEnd = newline < 0 ? text.length : newline;
    const line = text.slice(lineStart, lineEnd);
    const prefix = quoted.exec(line);
    if (prefix === null) return { closeStart: lineStart, end: lineStart };
    const content = line.slice(prefix[0].length);
    const contentIndent = /^[ \t]*/.exec(content)?.[0].length ?? 0;
    if (indent >= 4 && content.trim() !== '' && contentIndent < indent) {
      return { closeStart: lineStart, end: lineStart };
    }
    if (closeLine.test(line)) return { closeStart: lineStart, end: lineEnd };
    lineStart = lineEnd + 1;
  }
  return { closeStart: text.length, end: text.length };
}

function findFences(
  masked: string,
  offset: number,
  languages: readonly string[],
  out: SourceRange[],
): void {
  // A fence can sit inside a blockquote, so `>` markers may come before it on each line. It can
  // also sit inside a list item, so it can have 4 or more columns of indentation.
  const re = /^((?:[ \t]{0,3}>[ \t]?)*)([ \t]*)(`{3,}|~{3,})([^\n]*)\n?/gm;
  let searchFrom = 0;
  while (searchFrom < masked.length) {
    re.lastIndex = searchFrom;
    const open = re.exec(masked);
    if (open === null) break;
    const fence = open[3] ?? '';
    const marker = fence[0] ?? '`';
    const bodyStart = open.index + open[0].length;
    // The closing fence must have the same number of `>` markers as the opening fence.
    const depth = (open[1] ?? '').split('>').length - 1;
    const indent = (open[2] ?? '').length;
    // A closing fence can have at most 3 columns of indentation more than its container. At the top
    // level, more than 3 columns makes the line code, not a closing fence.
    const closeIndent = indent < 4 ? 3 : indent + 3;
    const closeLine = new RegExp(
      `^(?:[ \\t]{0,3}>[ \\t]?){${depth}}[ \\t]{0,${closeIndent}}${marker.repeat(fence.length)}${marker}*[ \\t]*$`,
    );
    const { closeStart, end } = findFenceEnd(masked, bodyStart, depth, indent, closeLine);
    if (fenceLanguageIsScanned(open[4] ?? '', languages)) {
      // Only the fence lines stay protected, so the info string is never read as prose. The body
      // is scanned. A fence nested inside it stays fully protected, whatever its language.
      // The `>` markers and the indentation before each fence line stay unmasked. The later
      // indented-code pass reads that indentation to know that the body is inside a list item.
      const openLead = (open[1] ?? '').length + (open[2] ?? '').length;
      out.push({ start: offset + open.index + openLead, end: offset + bodyStart });
      findFences(masked.slice(bodyStart, closeStart), offset + bodyStart, [], out);
      if (closeStart < end) {
        const closeLead =
          /^(?:[ \t]{0,3}>[ \t]?)*[ \t]*/.exec(masked.slice(closeStart, end))?.[0].length ?? 0;
        out.push({ start: offset + closeStart + closeLead, end: offset + end });
      }
    } else {
      out.push({ start: offset + open.index, end: offset + end });
    }
    searchFrom = end;
  }
}

/**
 * Fenced code blocks. The fence lines are protected together with the content so that a
 * language tag is never read as prose. A fence whose language is listed in
 * `scanCodeBlockLanguages` keeps only its fence lines protected.
 */
const fencedCodePass: Pass = {
  kind: 'fenced-code',
  opaque: true,
  note: 'Fenced code must never be rewritten or lexically judged.',
  find: (masked, _raw, options) => {
    if (options.fencedCode !== undefined) return [...options.fencedCode];
    const out: SourceRange[] = [];
    findFences(masked, 0, options.scanCodeBlockLanguages, out);
    return out;
  },
};

const htmlCommentPass: Pass = {
  kind: 'comment',
  opaque: true,
  note: 'HTML comments are not reader-visible prose.',
  find: regexPass(/<!--[\s\S]*?-->/g),
};

const htmlBlockPass: Pass = {
  kind: 'html-block',
  opaque: true,
  note: 'Raw HTML block markup is structural.',
  find: regexPass(/^[ \t]{0,3}<\/?[A-Za-z][^\n>]*>[ \t]*$/gm),
};

const htmlInlinePass: Pass = {
  kind: 'html-inline',
  opaque: true,
  note: 'Inline HTML tags are structural markup, not words.',
  find: regexPass(/<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>\n]*)?\/?>/g),
};

/** Indented code blocks: 4+ spaces after a blank line, outside list content. */
const indentedCodePass: Pass = {
  kind: 'indented-code',
  opaque: true,
  note: 'Indented code block.',
  find: (masked) => {
    const out: SourceRange[] = [];
    const lines: { start: number; end: number; text: string }[] = [];
    let offset = 0;
    for (const line of masked.split('\n')) {
      lines.push({ start: offset, end: offset + line.length, text: line });
      offset += line.length + 1;
    }
    let previousBlank = true;
    let listContext = false;
    let run: { start: number; end: number } | null = null;
    for (const line of lines) {
      const blank = line.text.trim().length === 0;
      const indented = /^(?: {4}|\t)/.test(line.text) && !blank;
      if (!blank && !indented) {
        listContext = /^[ \t]{0,3}(?:[-*+]|\d{1,9}[.)])[ \t]/.test(line.text);
      }
      if (indented && previousBlank && !listContext && run === null) {
        run = { start: line.start, end: line.end };
      } else if (run !== null && (indented || blank)) {
        run.end = line.end;
      } else if (run !== null) {
        out.push({ start: run.start, end: run.end });
        run = null;
      }
      if (!blank) previousBlank = false;
      else previousBlank = true;
    }
    if (run !== null) out.push(run);
    return out;
  },
};

/** Link reference definitions: `[label]: destination "title"`. */
const referenceDefinitionPass: Pass = {
  kind: 'reference-definition',
  opaque: true,
  note: 'Link reference definition.',
  find: regexPass(/^[ \t]{0,3}\[[^\]\n]+\]:[ \t]*\S+[ \t]*(?:"[^"\n]*")?[ \t]*$/gm),
};

/** Inline code spans with backtick-run matching. */
const inlineCodePass: Pass = {
  kind: 'inline-code',
  opaque: true,
  note: 'Inline code is a literal.',
  find: (masked) => {
    const out: SourceRange[] = [];
    let i = 0;
    while (i < masked.length) {
      if (masked[i] !== '`') {
        i += 1;
        continue;
      }
      let runLength = 0;
      while (masked[i + runLength] === '`') runLength += 1;
      const open = '`'.repeat(runLength);
      const searchFrom = i + runLength;
      let closeIndex = -1;
      let probe = searchFrom;
      while (probe < masked.length) {
        const found = masked.indexOf(open, probe);
        if (found < 0) break;
        let after = found + runLength;
        if (masked[after] === '`') {
          while (masked[after] === '`') after += 1;
          probe = after;
          continue;
        }
        closeIndex = found;
        break;
      }
      if (closeIndex < 0) {
        i += runLength;
        continue;
      }
      const end = closeIndex + runLength;
      if (masked.slice(i, end).includes('\n\n')) {
        i += runLength;
        continue;
      }
      out.push({ start: i, end });
      i = end;
    }
    return out;
  },
};

const mathPass: Pass = {
  kind: 'math',
  opaque: true,
  note: 'Mathematical notation.',
  find: (masked) => [
    ...regexPass(/\$\$[\s\S]*?\$\$/g)(masked, masked, defaultProtectedRegionOptions),
    ...regexPass(/(?<![\w$])\$(?!\s)[^$\n]{1,200}?(?<!\s)\$(?![\w$])/g)(
      masked,
      masked,
      defaultProtectedRegionOptions,
    ),
  ],
};

/**
 * `[text](destination "title")` — protect the destination, keep the link text as prose.
 *
 * The lookbehind matters: masking the `]` as well would leave the opening `[` unpaired, and
 * sentence-splitter's pair tracking then treats the remainder of the block as being inside a
 * bracket, collapsing every following sentence into one. The mask must keep brackets balanced.
 */
const linkDestinationPass: Pass = {
  kind: 'link-destination',
  opaque: true,
  note: 'Link destination is a literal address.',
  find: regexPass(
    /(?<=\])\((?:<[^>\n]*>|[^()\s]*(?:\([^()\s]*\))?[^()\s]*)(?:[ \t]+"[^"\n]*")?\)/g,
    0,
  ),
};

const autolinkPass: Pass = {
  kind: 'autolink',
  opaque: true,
  note: 'Autolink.',
  find: regexPass(/<(?:[A-Za-z][A-Za-z0-9+.-]*:\/\/|mailto:)[^>\s]+>/g),
};

const urlPass: Pass = {
  kind: 'url',
  opaque: true,
  note: 'URL.',
  find: regexPass(/\b(?:https?|ftps?|file|ssh|git):\/\/[^\s<>"')\]]+/g),
};

const emailPass: Pass = {
  kind: 'email',
  opaque: true,
  note: 'Email address.',
  find: regexPass(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g),
};

/**
 * GFM table markup: the delimiter row in full, and every pipe character of a table row.
 * Cell contents stay as prose so ordinary rules still apply inside cells.
 */
const tableMarkupPass: Pass = {
  kind: 'table-markup',
  opaque: true,
  note: 'Table structural markup.',
  find: (masked) => {
    const out: SourceRange[] = [];
    const lines: { start: number; text: string }[] = [];
    let offset = 0;
    for (const line of masked.split('\n')) {
      lines.push({ start: offset, text: line });
      offset += line.length + 1;
    }
    const delimiter = /^[ \t]*\|?[ \t]*:?-{1,}:?[ \t]*(?:\|[ \t]*:?-{1,}:?[ \t]*)*\|?[ \t]*$/;
    const inTable: boolean[] = Array.from({ length: lines.length }, () => false);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const next = lines[i + 1];
      if (line === undefined) continue;
      if (line.text.includes('|') && next !== undefined && delimiter.test(next.text)) {
        // header + delimiter + following contiguous rows containing a pipe
        inTable[i] = true;
        out.push({ start: next.start, end: next.start + next.text.length });
        inTable[i + 1] = true;
        for (let j = i + 2; j < lines.length; j += 1) {
          const row = lines[j];
          if (row === undefined || !row.text.includes('|') || row.text.trim().length === 0) break;
          inTable[j] = true;
        }
      }
    }
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (line === undefined || inTable[i] !== true) continue;
      for (let c = 0; c < line.text.length; c += 1) {
        if (line.text[c] === '|') out.push({ start: line.start + c, end: line.start + c + 1 });
      }
    }
    return out;
  },
};

const headingMarkerPass: Pass = {
  kind: 'heading-marker',
  opaque: true,
  note: 'Heading marker.',
  find: regexPass(/^[ \t]{0,3}(#{1,6})[ \t]+/gm, 0),
};

const blockquoteMarkerPass: Pass = {
  kind: 'blockquote-marker',
  opaque: true,
  note: 'Blockquote marker.',
  find: regexPass(/^[ \t]{0,3}(?:>[ \t]?)+/gm),
};

const listMarkerPass: Pass = {
  kind: 'list-marker',
  opaque: true,
  note: 'List marker; the ordinal is not a prose word.',
  find: regexPass(/^[ \t]*(?:[-*+]|\d{1,9}[.)])(?=[ \t])[ \t]*/gm),
};

/**
 * Emphasis markers. Single `_` is excluded on purpose: markdown does not treat intraword
 * underscores as emphasis, and masking them would destroy `snake_case` identifiers before the
 * identifier pass could recognise them.
 */
const emphasisMarkerPass: Pass = {
  kind: 'emphasis-marker',
  opaque: true,
  note: 'Emphasis marker.',
  find: regexPass(/\*{1,3}|__|~~/g),
};

const footnotePass: Pass = {
  kind: 'footnote-marker',
  opaque: true,
  note: 'Footnote reference.',
  find: regexPass(/\[\^[^\]\n]+\]/g),
};

/** `{{var}}`, `<PLACEHOLDER>`, `${VAR}`, `%s`, `%(name)s`, `$1`. */
const placeholderPass: Pass = {
  kind: 'placeholder',
  opaque: true,
  note: 'Placeholder token.',
  find: (masked) => [
    ...regexPass(/\{\{[^}\n]{1,120}\}\}/g)(masked, masked, defaultProtectedRegionOptions),
    ...regexPass(/\$\{[^}\n]{1,120}\}/g)(masked, masked, defaultProtectedRegionOptions),
    ...regexPass(/<[A-Z][A-Z0-9_-]{1,60}>/g)(masked, masked, defaultProtectedRegionOptions),
    ...regexPass(/%(?:\([A-Za-z_][A-Za-z0-9_]*\))?[sdifr]\b/g)(
      masked,
      masked,
      defaultProtectedRegionOptions,
    ),
    ...regexPass(/\$(?:[A-Z_][A-Z0-9_]{1,60}|\d{1,2})\b/g)(
      masked,
      masked,
      defaultProtectedRegionOptions,
    ),
  ],
};

const shellCommandPass: Pass = {
  kind: 'shell-command',
  opaque: true,
  note: 'Shell command line.',
  find: regexPass(/^[ \t]{0,3}[$#][ \t]+\S.*$/gm),
};

/** POSIX and Windows paths, and dotted relative paths. */
const filePathPass: Pass = {
  kind: 'file-path',
  opaque: true,
  note: 'File path.',
  find: (masked) => [
    ...regexPass(/(?:^|(?<=[\s("'[]))(?:\.{1,2}\/|\/)[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~*-]+)*\/?/g)(
      masked,
      masked,
      defaultProtectedRegionOptions,
    ),
    ...regexPass(/\b[A-Za-z]:\\[^\s"'<>|]+/g)(masked, masked, defaultProtectedRegionOptions),
    ...regexPass(/\b[A-Za-z0-9_-]+(?:\/[A-Za-z0-9._-]+)+\.[A-Za-z0-9]{1,8}\b/g)(
      masked,
      masked,
      defaultProtectedRegionOptions,
    ),
  ],
};

/**
 * Configuration assignments that appear outside a code fence.
 *
 * Deliberately strict: the value must be a single token and, for the `:` form, the key must be
 * lowercase. Without those constraints the pattern swallows admonition prose such as
 * `WARNING: Do not touch the busbar.` and `Note: see section 4.`, which are exactly the
 * passages this linter most needs to read.
 */
const configFragmentPass: Pass = {
  kind: 'config-fragment',
  opaque: true,
  note: 'Configuration key/value fragment.',
  find: (masked) => [
    ...regexPass(/^[ \t]{0,3}[A-Za-z_][A-Za-z0-9_.-]*[ \t]*=[ \t]*\S+[ \t]*$/gm)(
      masked,
      masked,
      defaultProtectedRegionOptions,
    ),
    ...regexPass(/^[ \t]{0,3}[a-z_][a-z0-9_.-]*[ \t]*:[ \t]*\S+[ \t]*$/gm)(
      masked,
      masked,
      defaultProtectedRegionOptions,
    ),
    // Mid-sentence assignment, e.g. `PRAGMA secure_delete=ON` or a quoted `auto_vacuum=FULL`.
    // Unlike the two alternatives above, this one is not anchored to line start/end. The key
    // must have at least one `_`/`.` separator (so a bare single word can never satisfy it) and
    // the value grammar never absorbs a trailing `.`, so a sentence-final period stays prose.
    ...regexPass(
      /\b(?:[A-Z]{2,12}[ \t]+)?[a-z][a-z0-9]*(?:[_.][a-z0-9]+)+=[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*/g,
    )(masked, masked, defaultProtectedRegionOptions),
  ],
};

/**
 * Identifiers: CamelCase, snake_case, SCREAMING_SNAKE, dotted API paths, function calls,
 * flags, and mixed alphanumeric part numbers. These are not ordinary words.
 */
const identifierPass: Pass = {
  kind: 'identifier',
  opaque: true,
  note: 'Code-shaped identifier.',
  find: (masked) => {
    const patterns: RegExp[] = [
      // Dotted API path or function call. Every segment must be at least two characters so
      // that `e.g.`, `i.e.` and `U.S.` stay prose and are handled by the abbreviation rule.
      /\b[A-Za-z_][A-Za-z0-9_]+(?:\.[A-Za-z_][A-Za-z0-9_]+)+(?:\(\s*\))?/g,
      /\b[A-Za-z_][A-Za-z0-9_]*\(\s*\)/g,
      // snake_case and SCREAMING_SNAKE_CASE
      /\b[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+\b/g,
      // internal CamelCase (requires a lower→upper transition after the first char)
      /\b[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]+)+\b/g,
      /\b[a-z]+(?:[A-Z][a-z0-9]+)+\b/g,
      // CLI flags
      /(?:^|(?<=\s))--?[A-Za-z][A-Za-z0-9-]*\b/g,
      // part numbers / mixed alphanumerics with a digit and a letter and a separator
      /\b[A-Z]{1,6}[0-9]{1,6}(?:[-/][A-Z0-9]{1,6})+\b/g,
      /\b[A-Z]{2,}[0-9]{2,}\b/g,
      // Standards-body citation numbers, e.g. `RFC 3986`, `FIPS 140-2`, `ISO 9001`.
      /\b[A-Z]{2,6}[ \t]\d{1,6}(?:[.-]\d+)*\b/g,
    ];
    const out: SourceRange[] = [];
    for (const re of patterns) {
      for (const m of masked.matchAll(re)) {
        if (containsMask(m[0])) continue;
        out.push({ start: m.index, end: m.index + m[0].length });
      }
    }
    return out;
  },
};

/**
 * Numeric expressions: quantities with units, tolerances, ranges, versions, percentages,
 * temperatures. Protected because rewriting a number is never acceptable, and because unit
 * abbreviations are not prose words.
 */
const numericPass: Pass = {
  kind: 'numeric-expression',
  opaque: true,
  note: 'Quantity, tolerance, version, or unit expression.',
  find: (masked) => {
    const patterns: RegExp[] = [
      /[+±-]?\d+(?:[.,]\d+)?(?:\s?[×x]\s?10\^?-?\d+)?\s?(?:°[CF]|K\b|%|mm|cm|m\b|km|in\b|ft\b|mil\b|µm|nm|kg|g\b|mg|lb\b|oz\b|N·m|Nm\b|lbf(?:·|-)?(?:ft|in)?|Pa\b|kPa|MPa|bar\b|psi\b|V\b|mV|kV|A\b|mA|W\b|kW|MW|Hz|kHz|MHz|GHz|Ω|ohm|ohms|F\b|µF|nF|pF|s\b|ms\b|µs|ns\b|min\b|h\b|hr\b|dB\b|rpm\b|L\b|mL\b|gal\b|B\b|KB|MB|GB|TB|Kib|KiB|MiB|GiB|TiB|bps|kbps|Mbps|Gbps)/g,
      /\b\d+(?:\.\d+){1,3}(?:-[A-Za-z0-9.]+)?\b/g,
      /[+-]?\d+(?:\.\d+)?\s?±\s?\d+(?:\.\d+)?/g,
      /\b\d+(?:\.\d+)?\s?(?:to|–|—|-)\s?\d+(?:\.\d+)?\b/g,
      /\b0x[0-9A-Fa-f]+\b/g,
      /\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b/g,
    ];
    const out: SourceRange[] = [];
    for (const re of patterns) {
      for (const m of masked.matchAll(re)) {
        if (containsMask(m[0])) continue;
        out.push({ start: m.index, end: m.index + m[0].length });
      }
    }
    return out;
  },
};

/**
 * Quoted literal UI text: a short double-quoted span that reads like a label or button caption.
 * Restricted to at most four tokens where every token is capitalised or all-caps, which keeps
 * ordinary quoted prose out.
 */
const quotedLiteralPass: Pass = {
  kind: 'quoted-literal',
  opaque: true,
  note: 'Quoted literal UI text.',
  find: (masked) => {
    const out: SourceRange[] = [];
    for (const m of masked.matchAll(/"([^"\n]{1,60})"/g)) {
      const inner = m[1];
      if (inner === undefined || containsMask(inner)) continue;
      const tokens = inner.trim().split(/\s+/);
      if (tokens.length > 4) continue;
      const literalLooking = tokens.every((t) => /^[A-Z0-9][A-Za-z0-9._>-]*$/.test(t));
      if (!literalLooking) continue;
      out.push({ start: m.index, end: m.index + m[0].length });
    }
    return out;
  },
};

const approvedTermPass: Pass = {
  kind: 'approved-term',
  opaque: true,
  note: 'Project-approved technical term.',
  find: (masked, _raw, options) => {
    const out: SourceRange[] = [];
    for (const term of options.approvedTerms) {
      if (term.trim().length === 0) continue;
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, 'gu');
      for (const m of masked.matchAll(re)) {
        out.push({ start: m.index, end: m.index + m[0].length });
      }
    }
    return out;
  },
};

/**
 * Operator-supplied patterns.
 *
 * `find` returns `SourceRange[]` and has no channel for a notice, so it cannot be the place a
 * refusal is *reported* — {@link screenExtraPatterns} is called once per run by the analysis entry
 * point, which does have one. It is called again here so that the decision about which patterns may
 * reach the engine lives in exactly one function: `extractProtectedRegions` is public and is called
 * with unscreened sources by the evaluation harness (`src/evaluation/evaluate.ts`) and by tests.
 * Re-screening an already-accepted list is idempotent and costs one scan of each source.
 */
const extraPatternPass: Pass = {
  kind: 'identifier',
  opaque: true,
  note: 'User-supplied protected pattern.',
  find: (masked, _raw, options) => {
    const out: SourceRange[] = [];
    for (const source of screenExtraPatterns(options.extraPatterns).accepted) {
      const re = new RegExp(source, 'gu');
      for (const m of masked.matchAll(re)) {
        if (m[0].length === 0) continue;
        out.push({ start: m.index, end: m.index + m[0].length });
      }
    }
    return out;
  },
};

/**
 * Credential-shaped tokens sitting in bare prose.
 *
 * Everything else in this file protects spans because they are not *prose*. This pass protects
 * spans because they must not *leave the machine*. Fenced blocks, inline code and `KEY=value`
 * fragments already cover the common shapes, but a key pasted into a sentence — "The account uses
 * AKIAIOSFODNN7EXAMPLE" — is, structurally, an ordinary word, so it survived masking and was
 * transmitted verbatim to the semantic service. Masking it here closes that path for every
 * downstream consumer at once, because every passage the broker sends is built from masked text.
 *
 * The patterns are deliberately narrow. A false positive costs one unchecked word; a false
 * negative sends a live secret to a network service, so where a shape is ambiguous this pass
 * prefers to match. It is a mitigation, not a secret scanner: it does not detect low-entropy
 * secrets that are indistinguishable from prose, and no configuration turns it off.
 */
const credentialPass: Pass = {
  kind: 'credential',
  opaque: true,
  note: 'Credential-shaped token: withheld from analysis and from any model request.',
  find: (masked) => {
    const patterns: RegExp[] = [
      // PEM blocks, header line through footer line.
      /-----BEGIN[^\n]*-----[\s\S]*?-----END[^\n]*-----/g,
      // Vendor-prefixed tokens. The prefix is the evidence; the body only has to be long enough
      // that an ordinary hyphenated word cannot reach it.
      /\bgh[pousr]_[A-Za-z0-9]{16,}\b/g,
      /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
      /\bsk-(?:live|test|proj|ant|or)?-?[A-Za-z0-9_-]{16,}\b/g,
      /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
      /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA|ABIA|ACCA|ASCA)[A-Z0-9]{12,}\b/g,
      /\bAIza[A-Za-z0-9_-]{30,}\b/g,
      /\bya29\.[A-Za-z0-9_-]{20,}\b/g,
      /\bglpat-[A-Za-z0-9_-]{16,}\b/g,
      /\bnpm_[A-Za-z0-9]{30,}\b/g,
      // JSON Web Tokens: three base64url segments, the first of which decodes to `{"`.
      /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
      // Hex digests and hex-encoded keys. 32 is the shortest that is not plausibly an identifier
      // a writer would type by hand, and prose has no 32-character all-hex words.
      /\b(?:[0-9a-f]{32,}|[0-9A-F]{32,})\b/g,
      // A credential noun bound to a value in prose. The value must carry a digit or be long,
      // which keeps "The password is set by the installer" out of the match.
      /\b(?:pass(?:word|phrase|wd)|secret|api[ -]?key|access[ -]?key|private[ -]?key|token|credential)s?\s*(?:is|are|=|:)\s*(["'`]?)([A-Za-z0-9_./+-]*(?:[0-9][A-Za-z0-9_./+-]*|[A-Za-z0-9_./+-]{11,}))\1/gi,
    ];
    const out: SourceRange[] = [];
    for (const re of patterns) {
      for (const m of masked.matchAll(re)) {
        if (containsMask(m[0])) continue;
        const value = m[2];
        if (value === undefined) {
          out.push({ start: m.index, end: m.index + m[0].length });
          continue;
        }
        // Only the value is protected; the sentence around it stays available to the prose rules,
        // which is the whole point of masking rather than dropping the passage.
        if (value.length < 4) continue;
        const rel = m[0].lastIndexOf(value);
        if (rel < 0) continue;
        out.push({ start: m.index + rel, end: m.index + rel + value.length });
      }
    }
    // Mixed-class high-entropy runs, checked separately because the class test is not expressible
    // as one regular expression without catastrophic alternation.
    for (const m of masked.matchAll(/\b[A-Za-z0-9_+/-]{24,}={0,2}(?![A-Za-z0-9_+/=-])/g)) {
      const token = m[0];
      if (containsMask(token)) continue;
      const classes =
        Number(/[a-z]/.test(token)) + Number(/[A-Z]/.test(token)) + Number(/[0-9]/.test(token));
      if (classes < 3) continue;
      out.push({ start: m.index, end: m.index + token.length });
    }
    return out;
  },
};

/**
 * Region kinds whose matched literal text represents a name a document author chose deliberately
 * (a config key/value, an identifier, a quoted literal, project terminology, or a product name) —
 * as opposed to a kind such as `url` or `credential` whose text is not a naming decision at all.
 * Used by {@link corroboratedConstantPass} to decide which earlier regions are eligible evidence.
 */
const NAMING_KINDS: ReadonlySet<ProtectedRegionKind> = new Set([
  'config-fragment',
  'identifier',
  'quoted-literal',
  'approved-term',
  'product-identifier',
]);

/** Shortest literal or segment {@link buildProtectedLiteralIndex} will index. */
const MIN_SEGMENT_LENGTH = 2;

/**
 * Builds the set of literal strings a bare all-caps token can be corroborated against: the full
 * text of every eligible naming region, plus each `_`/`.`/whitespace/quote/`=`-delimited segment
 * of that text that is itself all-caps (so `LLVM_ENABLE_PROJECTS` also indexes bare `LLVM`).
 */
function buildProtectedLiteralIndex(
  raw: string,
  priorRegions: readonly ProtectedRegion[],
): ReadonlySet<string> {
  const index = new Set<string>();
  for (const region of priorRegions) {
    if (!region.opaque || !NAMING_KINDS.has(region.kind)) continue;
    const literal = raw.slice(region.range.start, region.range.end).trim();
    if (literal.length >= MIN_SEGMENT_LENGTH) index.add(literal);
    for (const segment of literal.split(/[_.\-\s"'=]+/)) {
      if (segment.length >= MIN_SEGMENT_LENGTH && /^[A-Z0-9]+$/.test(segment)) {
        index.add(segment);
      }
    }
  }
  return index;
}

/**
 * Protects a bare all-caps token (e.g. `LLVM`, `FULL`, `ON`) that is not, on its own, shaped like
 * any other protected kind, but is corroborated elsewhere in the same document by a region a
 * naming-shaped pass already recognised (e.g. an `identifier` region `LLVM_ENABLE_PROJECTS`, or a
 * `config-fragment` region containing `=FULL`). A single non-iterative sweep: it only consults
 * `priorRegions` as accumulated by passes earlier in the same pass array, never spans it itself
 * produces, and never re-runs against its own output.
 */
const corroboratedConstantPass: Pass = {
  kind: 'constant',
  opaque: true,
  note: 'Bare token corroborated by a naming region elsewhere in the document.',
  find: (masked, raw, _options, priorRegions = []) => {
    const index = buildProtectedLiteralIndex(raw, priorRegions);
    const out: SourceRange[] = [];
    for (const m of masked.matchAll(/\b[A-Z][A-Z0-9]{1,9}\b/g)) {
      if (containsMask(m[0])) continue;
      if (!index.has(m[0])) continue;
      out.push({ start: m.index, end: m.index + m[0].length });
    }
    return out;
  },
};

const MARKDOWN_PASSES: readonly Pass[] = [
  frontMatterPass,
  fencedCodePass,
  htmlCommentPass,
  htmlBlockPass,
  indentedCodePass,
  referenceDefinitionPass,
  inlineCodePass,
  mathPass,
  linkDestinationPass,
  autolinkPass,
  urlPass,
  emailPass,
  tableMarkupPass,
  headingMarkerPass,
  blockquoteMarkerPass,
  listMarkerPass,
  footnotePass,
  htmlInlinePass,
  // Credentials run ahead of user terminology: a redaction guarantee that a terminology list can
  // switch off is not a guarantee.
  credentialPass,
  // User-declared terminology and user patterns run before every heuristic pass. Otherwise a
  // multi-word approved term such as `Acme WidgetPro` fails to match, because the heuristic
  // CamelCase pass has already masked half of it.
  approvedTermPass,
  extraPatternPass,
  placeholderPass,
  shellCommandPass,
  filePathPass,
  configFragmentPass,
  identifierPass,
  numericPass,
  // Emphasis runs after the identifier pass so that `**snake_case**` yields both a marker
  // region and an intact identifier region.
  emphasisMarkerPass,
  quotedLiteralPass,
  corroboratedConstantPass,
];

/** Plain text has no markdown structure, so structural passes are omitted. */
const PLAIN_TEXT_PASSES: readonly Pass[] = [
  urlPass,
  emailPass,
  credentialPass,
  approvedTermPass,
  extraPatternPass,
  placeholderPass,
  shellCommandPass,
  filePathPass,
  configFragmentPass,
  identifierPass,
  numericPass,
  quotedLiteralPass,
  corroboratedConstantPass,
];

/**
 * Extract every protected region from `text`.
 *
 * Passes run in a fixed order against progressively-masked text. A later pattern therefore
 * cannot match inside an already-protected span, which is what makes the result stable and
 * order-independent for callers.
 */
export function extractProtectedRegions(
  text: string,
  options: ProtectedRegionOptions = defaultProtectedRegionOptions,
): ProtectedRegion[] {
  const passes = options.format === 'markdown' ? MARKDOWN_PASSES : PLAIN_TEXT_PASSES;
  const regions: ProtectedRegion[] = [];
  const opaqueRanges: SourceRange[] = [];
  let masked = text;

  for (const pass of passes) {
    const found = pass.find(masked, text, options, regions);
    const clean = found.filter((r) => r.end > r.start && r.start >= 0 && r.end <= text.length);
    if (clean.length === 0) continue;
    for (const range of mergeRanges(clean)) {
      regions.push({ kind: pass.kind, range, opaque: pass.opaque, note: pass.note });
      if (pass.opaque) opaqueRanges.push(range);
    }
    masked = maskRanges(text, mergeRanges(opaqueRanges));
  }

  regions.sort((a, b) => a.range.start - b.range.start || a.range.end - b.range.end);
  return regions;
}

export function opaqueRangesOf(regions: readonly ProtectedRegion[]): SourceRange[] {
  return mergeRanges(regions.filter((r) => r.opaque).map((r) => r.range));
}
