#!/usr/bin/env node
// Runs each case in prompts.json through Claude Code in three arms and writes the replies to a
// snapshot. score.ts reads the snapshot offline, so a scoring change needs no new model calls.
//
// Arms:
//   baseline    — the default Claude Code system prompt only.
//   instruction — plus one sentence that asks for ASD-STE100.
//   skill       — plus that sentence, the companion skill's SKILL.md and its word list.
// The honest comparison is skill against instruction: what the skill adds on top of the plain ask.
//
// Each call runs in an empty temporary directory with no user settings, no MCP servers, no
// skills, no slash commands and no tools. So no CLAUDE.md, plugin or hook reaches any arm.
//
// Environment:
//   STE_EVAL_MODEL    --model value (default: sonnet)
//   STE_EVAL_REPEATS  replies per case and arm (default: 1)
//   STE_EVAL_OUT      snapshot path (default: evals/ste-companion/snapshots/<model>.json)
//   STE_EVAL_TIMEOUT  seconds for one call (default: 300)

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');

export const INSTRUCTION =
  'All output to the user should be thought through step by step and written to ASD-STE100 standards.';

const skill = readFileSync(join(ROOT, '.claude/skills/ste-ai-companion/SKILL.md'), 'utf8');
// The arm has no tools, so it cannot open the reference file that SKILL.md links. Append it.
const wordList = readFileSync(
  join(ROOT, '.claude/skills/ste-ai-companion/references/word-list.md'),
  'utf8',
);
const arms = {
  baseline: null,
  instruction: INSTRUCTION,
  skill: `${INSTRUCTION}\n\n${skill}\n\n${wordList}`,
};

const model = process.env.STE_EVAL_MODEL ?? 'sonnet';
const repeats = Number(process.env.STE_EVAL_REPEATS ?? 1);
const timeoutMs = Number(process.env.STE_EVAL_TIMEOUT ?? 300) * 1000;
const out = process.env.STE_EVAL_OUT ?? join(HERE, 'snapshots', `${model}.json`);
const { cases } = JSON.parse(readFileSync(join(HERE, 'prompts.json'), 'utf8'));

function call(prompt, append) {
  const cwd = mkdtempSync(join(tmpdir(), 'ste-eval-'));
  const args = [
    '-p',
    '--output-format',
    'json',
    '--model',
    model,
    '--setting-sources',
    'project',
    '--strict-mcp-config',
    '--disable-slash-commands',
    '--no-session-persistence',
    '--tools',
    '',
  ];
  if (append !== null) args.push('--append-system-prompt', append);
  try {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const r = spawnSync('claude', args, {
        cwd,
        input: prompt,
        encoding: 'utf8',
        timeout: timeoutMs,
      });
      if (r.status === 0) {
        const json = JSON.parse(r.stdout);
        if (!json.is_error)
          return { text: json.result, usage: json.usage, costUsd: json.total_cost_usd };
      }
      process.stderr.write(`retry ${attempt + 1}: ${(r.stderr || r.stdout || '').slice(0, 200)}\n`);
    }
    throw new Error('claude call failed three times');
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

mkdirSync(dirname(out), { recursive: true });
const cli = spawnSync('claude', ['--version'], { encoding: 'utf8' }).stdout.trim();
const metadata = { model, repeats, cli, generated: new Date().toISOString() };
// Save after each call, so a failed call keeps the finished replies.
const save = (results) => writeFileSync(out, `${JSON.stringify({ metadata, results }, null, 2)}\n`);
const results = [];
for (const c of cases) {
  for (const [arm, append] of Object.entries(arms)) {
    for (let rep = 0; rep < repeats; rep += 1) {
      process.stderr.write(`${c.id} ${arm} ${rep + 1}/${repeats}\n`);
      results.push({ caseId: c.id, arm, rep, ...call(c.prompt, append) });
      save(results);
    }
  }
}

process.stderr.write(`wrote ${out}\n`);
