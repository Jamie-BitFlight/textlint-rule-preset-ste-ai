import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import { annotationSchema } from '../../src/fixture-tools/annotation-schema.js';

/**
 * The corpus precision figures, derived rather than transcribed.
 *
 * `docs/provisional-rules.md` shows counts of reviewer-adjudicated candidates. Those counts are a
 * property of `fixtures/annotations/*.json`, and they move whenever a dependency changes which
 * candidates the heuristics raise. Every earlier copy of them was kept by hand and went stale. These
 * tests recompute the counts from the annotations and compare them with the committed table, so a
 * stale figure fails CI instead of surviving review. Prose elsewhere points at that table and
 * carries no copy of its own. The record table in `docs/fixtures.md` carries no count at all.
 */

const ROOT = resolve(import.meta.dirname, '..', '..');
const ANNOTATIONS = resolve(ROOT, 'fixtures', 'annotations');

interface RuleFigures {
  candidates: number;
  confirmed: number;
  nonDefects: number;
}

function derivedFigures(): Map<string, RuleFigures> {
  const figures = new Map<string, RuleFigures>();
  for (const file of readdirSync(ANNOTATIONS).filter((name) => name.endsWith('.json'))) {
    const annotation = annotationSchema.parse(
      JSON.parse(readFileSync(resolve(ANNOTATIONS, file), 'utf8')),
    );
    for (const record of annotation.candidateAdjudications ?? []) {
      const entry = figures.get(record.ruleId) ?? { candidates: 0, confirmed: 0, nonDefects: 0 };
      entry.candidates += 1;
      if (record.verdict === 'violation') entry.confirmed += 1;
      else entry.nonDefects += 1;
      figures.set(record.ruleId, entry);
    }
  }
  return figures;
}

function total(figures: Map<string, RuleFigures>): RuleFigures {
  const sum = { candidates: 0, confirmed: 0, nonDefects: 0 };
  for (const entry of figures.values()) {
    sum.candidates += entry.candidates;
    sum.confirmed += entry.confirmed;
    sum.nonDefects += entry.nonDefects;
  }
  return sum;
}

function readDoc(name: string): string {
  return readFileSync(resolve(ROOT, 'docs', name), 'utf8');
}

describe('corpus figures in the docs match the annotations', () => {
  it('docs/provisional-rules.md: the measured-precision table', () => {
    const doc = readDoc('provisional-rules.md');
    const rows = new Map<string, RuleFigures>();
    for (const match of doc.matchAll(
      /^\| `([a-z-]+)`\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|$/gmu,
    )) {
      const [, ruleId, candidates, confirmed, nonDefects] = match;
      if (ruleId === undefined) continue;
      rows.set(ruleId, {
        candidates: Number(candidates),
        confirmed: Number(confirmed),
        nonDefects: Number(nonDefects),
      });
    }
    const totalRow =
      /^\| \*\*Total\*\*\s*\|\s*\*\*(\d+)\*\*\s*\|\s*\*\*(\d+)\*\*\s*\|\s*\*\*(\d+)\*\*\s*\|$/mu.exec(
        doc,
      );

    const derived = derivedFigures();
    expect(Object.fromEntries(rows)).toEqual(Object.fromEntries(derived));
    expect(totalRow?.slice(1).map(Number)).toEqual(Object.values(total(derived)));
  });

  it('docs/fixtures.md: the record table carries no hand-kept count', () => {
    // `scripts/ci/check-annotation-provenance.sh` declares the counts. A copy in the table only
    // moves out of step with them.
    const rows = readDoc('fixtures.md')
      .split('\n')
      .filter((line) => /^\| `(?:candidateAdjudications|changes)` \|/u.test(line));
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      const cells = row.split('|').map((cell) => cell.trim());
      expect(cells.filter((cell) => /^\d+$/u.test(cell))).toEqual([]);
    }
  });

  it('docs/fixtures.md: names every verdict file and the run it holds', () => {
    // A new verdict file is a new source of adjudications. The section that says where the records
    // come from must name it, or it describes a smaller set of runs than the corpus holds.
    const doc = readDoc('fixtures.md');
    const section = doc.slice(
      doc.indexOf('## How the adjudication was run'),
      doc.indexOf('## What the records are bound to'),
    );
    const verdicts = resolve(ROOT, 'fixtures', 'verdicts');
    for (const file of readdirSync(verdicts).filter((name) => name.endsWith('.json'))) {
      const parsed: unknown = JSON.parse(readFileSync(resolve(verdicts, file), 'utf8'));
      const reviewer =
        typeof parsed === 'object' && parsed !== null && 'reviewer' in parsed
          ? String(parsed.reviewer)
          : '';
      expect(section, file).toContain(`\`${file}\``);
      expect(section, file).toContain(`\`${reviewer}\``);
    }
  });
});
