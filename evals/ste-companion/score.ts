// Scores a snapshot from run.mjs offline: no model calls. Each reply goes through this
// repository's own deterministic analysis with the default config, the same check that the chat
// hook runs.
//
//   npx tsx evals/ste-companion/score.ts [snapshot.json]

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { z } from 'zod';

import { analyseTextDeterministic } from '../../src/analysis/analyse.js';

const usageSchema = z.object({
  input_tokens: z.number(),
  cache_creation_input_tokens: z.number(),
  cache_read_input_tokens: z.number(),
  output_tokens: z.number(),
});
const snapshotSchema = z.object({
  metadata: z.record(z.string(), z.unknown()),
  results: z.array(
    z.object({
      caseId: z.string(),
      arm: z.string(),
      rep: z.number(),
      text: z.string(),
      usage: usageSchema,
      costUsd: z.number(),
    }),
  ),
});
const promptsSchema = z.object({
  cases: z.array(
    z.object({
      id: z.string(),
      mustInclude: z.array(z.string()),
      mustIncludeCaseSensitive: z.array(z.string()).default([]),
    }),
  ),
});

const HERE = dirname(fileURLToPath(import.meta.url));
const path = process.argv[2] ?? join(HERE, 'snapshots', 'sonnet.json');
const snapshot = snapshotSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
const cases = new Map(
  promptsSchema
    .parse(JSON.parse(readFileSync(join(HERE, 'prompts.json'), 'utf8')))
    .cases.map((c) => [c.id, c]),
);

// STE_EVAL_RULES_OFF=a,b scores as if those rules were off, for example a rule that a later
// change turns off by default.
const off = (process.env['STE_EVAL_RULES_OFF'] ?? '').split(',').filter(Boolean);
const config = {
  rules: Object.fromEntries(off.map((id: string) => [id, { enabled: false }])),
};

const median = (xs: number[]): number => {
  const s = xs.toSorted((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? ((s[m - 1] ?? 0) + (s[m] ?? 0)) / 2 : (s[m] ?? 0);
};

interface Row {
  replies: number;
  clean: number;
  errors: number;
  words: number;
  facts: number;
  outTokens: number[];
  inTokens: number[];
  cost: number;
  rules: Map<string, number>;
}
const rows = new Map<string, Row>();
const failedFacts: string[] = [];

for (const r of snapshot.results) {
  const row: Row = rows.get(r.arm) ?? {
    replies: 0,
    clean: 0,
    errors: 0,
    words: 0,
    facts: 0,
    outTokens: [],
    inTokens: [],
    cost: 0,
    rules: new Map(),
  };
  rows.set(r.arm, row);
  const errors = analyseTextDeterministic(r.text, { config }).diagnostics.filter(
    (d) => d.category === 'deterministic-violation' && d.severity === 'error',
  );
  row.replies += 1;
  row.clean += errors.length === 0 ? 1 : 0;
  row.errors += errors.length;
  row.words += r.text.split(/\s+/u).filter(Boolean).length;
  for (const d of errors) row.rules.set(d.ruleId, (row.rules.get(d.ruleId) ?? 0) + 1);
  const facts = cases.get(r.caseId);
  const missing = [
    ...(facts?.mustInclude ?? []).filter((p) => !new RegExp(p, 'iu').test(r.text)),
    ...(facts?.mustIncludeCaseSensitive ?? []).filter((p) => !new RegExp(p, 'u').test(r.text)),
  ];
  if (missing.length === 0) row.facts += 1;
  else failedFacts.push(`${r.arm} ${r.caseId}#${r.rep}: missing ${missing.join(', ')}`);
  row.outTokens.push(r.usage.output_tokens);
  row.inTokens.push(
    r.usage.input_tokens + r.usage.cache_creation_input_tokens + r.usage.cache_read_input_tokens,
  );
  row.cost += r.costUsd;
}

const pct = (n: number, d: number): string => `${Math.round((100 * n) / d)}%`;
console.log(`Snapshot: ${path}`);
console.log(`Metadata: ${JSON.stringify(snapshot.metadata)}`);
console.log(`Rules off: ${off.join(', ') || 'none'}\n`);
console.log(
  '| Arm | Replies | Pass the hook | Errors per 100 words | Facts kept | Mean words | Median output tokens | Median input tokens | Cost (USD) |',
);
console.log('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
for (const [arm, row] of rows) {
  console.log(
    `| ${arm} | ${row.replies} | ${pct(row.clean, row.replies)} | ${((100 * row.errors) / row.words).toFixed(2)} | ${pct(row.facts, row.replies)} | ${Math.round(row.words / row.replies)} | ${median(row.outTokens)} | ${median(row.inTokens)} | ${row.cost.toFixed(2)} |`,
  );
}
console.log('\nErrors by rule:');
for (const [arm, row] of rows) {
  const top = [...row.rules].toSorted((a, b) => b[1] - a[1]);
  console.log(`- ${arm}: ${top.map(([id, n]) => `${id} ${n}`).join(', ') || 'none'}`);
}
if (failedFacts.length > 0)
  console.log(`\nMissing facts:\n${failedFacts.map((f) => `- ${f}`).join('\n')}`);
