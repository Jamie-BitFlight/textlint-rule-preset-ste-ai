#!/usr/bin/env node
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs as parseArgsNode, type ParseArgsOptionsConfig } from 'node:util';
import { analyseText, analyseTextDeterministic } from '../analysis/analyse.js';
import { resolveConfig, resolveConfigForFile, type SteAiConfig } from '../core/config.js';
import type { AnalysedDocument, Diagnostic, RunNotice, SuppressionRecord } from '../core/types.js';
import { deterministicRules } from '../deterministic/index.js';
import { evaluatorDefinitions } from '../semantic/evaluators.js';
import { packPermitsConformanceClaim, verifiedAuthority } from '../rule-pack/loader.js';
import { loadSharedConfig } from '../textlint/shared-config.js';
import { stagedProse, type StagedSource } from './staged.js';

/**
 * `ste-ai` — a thin CLI over the programmatic API.
 *
 * It exists for machine-readable output and for inspecting the rule set. Linting a project is
 * normally done through textlint; this command is for CI jobs that want the full diagnostic
 * structure (categories, model-reported confidence, thresholds, traces) that textlint formatters
 * cannot express.
 */

const USAGE = `ste-ai — Simplified Technical English linter (provisional; not ASD-STE100 certified)

Usage:
  ste-ai lint <file...> [options]     Lint files and print diagnostics
  ste-ai lint --staged [options]      Lint the staged *.md and *.txt files, as git commit records them
  ste-ai rules [--json]               List rules with their authority status
  ste-ai evaluators [--json]          List semantic evaluators

Options:
  --json                  Machine-readable output on stdout
  --deterministic-only    Never contact the semantic service
  --semantic              Enable semantic adjudication
                          Without either flag, semantic.enabled from the config applies
  --endpoint <url>        llama.cpp endpoint (default http://127.0.0.1:8080)
  --model <id>            Model id recorded in traces
  --trace                 Print one trace line per semantic request to stderr
  --config <path>         JSON config file (see docs/configuration.md)
  --format <markdown|text>
  --min-severity <info|warning|error>
  --fail-on-review        Exit non-zero when review-required diagnostics are present
  --staged                Read each staged *.md and *.txt file from the git index, not the disk
  -h, --help
`;

interface Args {
  readonly command: string;
  readonly files: string[];
  readonly flags: Map<string, string | boolean>;
}

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

/**
 * Recognised options. An unknown `--flag` is a usage error rather than an ignored token: a typo such
 * as `--semantci` used to fall through silently to deterministic-only mode, producing a clean-looking
 * report for a run the operator believed was using a model. `strict: true` below (`node:util`'s own
 * default) is what still enforces that, now via the standard library instead of a hand-rolled set
 * membership check.
 */
const OPTIONS: ParseArgsOptionsConfig = {
  json: { type: 'boolean' },
  'deterministic-only': { type: 'boolean' },
  semantic: { type: 'boolean' },
  trace: { type: 'boolean' },
  'fail-on-review': { type: 'boolean' },
  staged: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  endpoint: { type: 'string' },
  model: { type: 'string' },
  config: { type: 'string' },
  format: { type: 'string' },
  'min-severity': { type: 'string' },
};

function parseArgs(argv: readonly string[]): Args {
  let parsed: ReturnType<typeof parseArgsNode>;
  try {
    parsed = parseArgsNode({
      args: [...argv],
      options: OPTIONS,
      strict: true,
      allowPositionals: true,
    });
  } catch (error) {
    // `node:util.parseArgs` throws a `TypeError` (`ERR_PARSE_ARGS_UNKNOWN_OPTION`,
    // `ERR_PARSE_ARGS_INVALID_OPTION_VALUE`, …) for exactly the same input shapes the previous
    // hand-rolled parser rejected: an unknown `--flag`, or a valued flag given no value. Recast as
    // `UsageError` so `main()`'s existing catch — print `USAGE`, exit 2 — still fires unchanged.
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }

  const flags = new Map<string, string | boolean>();
  for (const [name, value] of Object.entries(parsed.values)) {
    if (typeof value === 'string' || typeof value === 'boolean') flags.set(name, value);
  }
  const [command = '', ...files] = parsed.positionals;
  return { command, files, flags };
}

const SEVERITY_ORDER = { info: 0, warning: 1, error: 2 } as const;

/** Real type guard rather than a cast: `in` alone narrows `SEVERITY_ORDER`, not `value`. */
function isSeverityKey(value: string): value is keyof typeof SEVERITY_ORDER {
  return value in SEVERITY_ORDER;
}

function loadBaseConfig(args: Args): SteAiConfig {
  const configPath = args.flags.get('config');
  const base: SteAiConfig =
    typeof configPath === 'string'
      ? // The file's shape is genuinely unknown until validated — `JSON.parse` returns `any`, and
        // an assertion would only assume correctness, not check it. `resolveConfig` is the same
        // function every other entry point (the shared config file, the programmatic API) uses for
        // this boundary, so a malformed `--config` file fails loudly with the same named-key
        // message as everywhere else, instead of a raw `ZodError`'s JSON issue dump.
        resolveConfig(JSON.parse(readFileSync(configPath, 'utf8')))
      : // No `--config` given: fall back to the same shared-config discovery the textlint adapter
        // uses (`STE_AI_CONFIG`, then `.ste-ai.json`/`.ste-ai.jsonc`/`ste-ai.config.json` in
        // `process.cwd()`), documented in docs/configuration.md's "Shared configuration file"
        // resolution order. Without this, `ste-ai lint` run bare — as a pre-commit or Husky hook
        // does — silently applied only built-in defaults, ignoring a project's own approved terms
        // or rule pack even though `textlint --config .textlintrc.json` in the same project
        // respected them. `loadSharedConfig(undefined)` searches `process.cwd()` only, which is
        // right here: the CLI has no "textlint config base directory" of its own to search first.
        loadSharedConfig(undefined).config;
  return base;
}

/**
 * The configuration for one file: the file's `overrides` first, then the command-line flags, so a
 * flag always wins over an override. Without `--semantic` or `--deterministic-only`, the file's own
 * `semantic.enabled` applies. `--deterministic-only` wins over `--semantic`.
 */
function configForFile(base: SteAiConfig, file: string, args: Args): SteAiConfig {
  const fileConfig = resolveConfigForFile(base, file, process.cwd());
  const semanticEnabled =
    args.flags.get('deterministic-only') === true
      ? false
      : args.flags.get('semantic') === true || fileConfig.semantic.enabled;
  const endpoint = args.flags.get('endpoint');
  const model = args.flags.get('model');
  return {
    ...fileConfig,
    overrides: [],
    semantic: {
      ...fileConfig.semantic,
      enabled: semanticEnabled,
      ...(typeof endpoint === 'string' ? { endpoint } : {}),
      ...(typeof model === 'string' ? { model } : {}),
      ...(args.flags.get('trace') === true ? { trace: true } : {}),
    },
  };
}

/**
 * What `lint` reads. With `--staged`, each staged prose file's index content under its real path, so
 * `configForFile` sees the same path a bare `ste-ai lint <path>` does. Otherwise each named file from
 * disk. Undefined after a usage error, which this function has already printed.
 */
function lintSources(args: Args): readonly StagedSource[] | undefined {
  if (args.flags.get('staged') !== true) {
    if (args.files.length === 0) {
      process.stderr.write('ste-ai lint needs at least one file, or --staged\n');
      return undefined;
    }
    return args.files.map((file) => ({ file, text: readFileSync(file, 'utf8') }));
  }
  if (args.files.length > 0) {
    process.stderr.write('ste-ai lint --staged takes no file arguments\n');
    return undefined;
  }
  let selection: ReturnType<typeof stagedProse>;
  try {
    selection = stagedProse();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    process.stderr.write(`ste-ai lint --staged could not read the git index: ${detail}\n`);
    return undefined;
  }
  for (const skipped of selection.skipped) {
    process.stderr.write(`Not linted, ${skipped.reason}: ${skipped.file}\n`);
  }
  return selection.sources;
}

async function lint(args: Args): Promise<number> {
  const sources = lintSources(args);
  if (sources === undefined) return 2;
  // Loaded at the first file, not before. Only `--staged` can select nothing, and a commit with no
  // staged prose then passes without reading the configuration, so an unfinished config edit does
  // not block a code-only commit. The report below still prints, empty.
  let baseConfig: SteAiConfig | undefined;
  const formatFlag = args.flags.get('format');
  const minSeverity = args.flags.get('min-severity');
  const threshold =
    typeof minSeverity === 'string' && isSeverityKey(minSeverity) ? SEVERITY_ORDER[minSeverity] : 0;

  const results: {
    file: string;
    diagnostics: Diagnostic[];
    notices: readonly RunNotice[];
    suppressions: readonly SuppressionRecord[];
    packAuthority: string;
    declaredAuthority: string;
    conformanceClaim: string;
  }[] = [];

  // Kept beside `results` rather than in it: the entries above are serialised verbatim by `--json`,
  // and a document is neither serialisable nor anything a consumer of that output asked for.
  const documents: AnalysedDocument[] = [];

  for (const { file, text } of sources) {
    baseConfig ??= loadBaseConfig(args);
    const config = configForFile(baseConfig, file, args);
    const format =
      typeof formatFlag === 'string' && (formatFlag === 'markdown' || formatFlag === 'text')
        ? formatFlag
        : /\.(txt|text)$/i.test(file)
          ? 'text'
          : 'markdown';
    const analysis = !config.semantic.enabled
      ? analyseTextDeterministic(text, { path: file, format, config })
      : await analyseText(text, {
          path: file,
          format,
          config,
          brokerDeps: {
            trace: (t) => {
              if (args.flags.get('trace') === true) {
                process.stderr.write(`${JSON.stringify({ trace: t })}\n`);
              }
            },
          },
        });
    documents.push(analysis.document);
    results.push({
      file,
      diagnostics: analysis.diagnostics.filter((d) => SEVERITY_ORDER[d.severity] >= threshold),
      notices: analysis.notices,
      suppressions: analysis.suppressions,
      packAuthority: verifiedAuthority(analysis.pack, analysis.config.trustedRulePackIds),
      declaredAuthority: analysis.pack.metadata.authority,
      conformanceClaim: packPermitsConformanceClaim(
        analysis.pack,
        analysis.config.trustedRulePackIds,
      )
        ? analysis.pack.metadata.conformanceClaim
        : 'none',
    });
  }

  const totalErrors = results.reduce(
    (n, r) => n + r.diagnostics.filter((d) => d.severity === 'error').length,
    0,
  );
  const totalReview = results.reduce(
    (n, r) => n + r.diagnostics.filter((d) => d.category === 'review-required').length,
    0,
  );
  // An `error`-level run notice means "this run has less information, or fewer protections, than
  // the operator configured" -- reported in `result.notices` either way, but loud enough there to
  // also gate the exit code so CI notices, not just a human reading output by hand. Gating on
  // `level` rather than a named set of codes is deliberate: an earlier version of this check listed
  // `semantic-service-failure` and `invalid-protected-pattern` by name, and missed
  // `rule-options-invalid` -- a skipped rule is exactly the same "operator's configuration silently
  // didn't take effect" consequence -- because nothing forces every future `error`-level notice code
  // to be added to that list. Every current run-notice code that can reach `error` (checked directly
  // against the notice producers: `semantic-service-failure`, `invalid-protected-pattern`,
  // `rule-options-invalid` -- every other code is fixed at `info` or `warning`) already belongs here;
  // this reads that from the notices themselves instead of duplicating it into a second list that
  // can drift from the first.
  const infraFailure = results.some((r) => r.notices.some((n) => n.level === 'error'));

  if (args.flags.get('json') === true) {
    process.stdout.write(
      `${JSON.stringify(
        {
          tool: 'ste-ai',
          conformance: {
            claim: results[0]?.conformanceClaim ?? 'none',
            packAuthority: results[0]?.packAuthority ?? 'provisional',
            disclaimer:
              'This tool does not certify conformance with any controlled-language standard.',
          },
          results,
        },
        null,
        2,
      )}\n`,
    );
  } else {
    for (const [index, result] of results.entries()) {
      process.stdout.write(`\n${result.file}\n`);
      if (result.diagnostics.length === 0) {
        process.stdout.write('  no diagnostics\n');
      }
      for (const d of result.diagnostics) {
        const confidence =
          d.modelReportedConfidence === undefined
            ? ''
            : ` model-confidence=${d.modelReportedConfidence.toFixed(2)} threshold=${d.decisionThreshold?.toFixed(2) ?? '?'}`;
        process.stdout.write(
          `  ${d.severity.padEnd(7)} ${d.category.padEnd(29)} ${d.ruleId}${confidence}\n` +
            `          ${d.message}\n`,
        );
      }
      for (const notice of result.notices) {
        process.stdout.write(
          `  notice  ${notice.level.padEnd(7)} ${notice.code}: ${notice.message}\n`,
        );
      }
      // What a suppression withheld is printed even though it is not a diagnostic: a run that says
      // nothing about the findings an author ruled out is a run that reports silence as compliance.
      const document = documents[index];
      for (const suppression of result.suppressions) {
        const position = document?.positionAt(suppression.range.start);
        // `positionAt` returns the textlint AST's 0-based column, which is right for an AST and
        // wrong for a line a person reads next to their editor's gutter. The JSON range is left
        // as the raw offset it is.
        const column = position === undefined ? 1 : position.column + 1;
        process.stdout.write(
          `  suppressed  ${suppression.ruleId} at ${position?.line ?? 1}:${column}` +
            ` — ${suppression.reason}\n`,
        );
      }
    }
    process.stdout.write(
      `\n${totalErrors} error(s), ${totalReview} review-required. Provisional rules only; no conformance claim.\n`,
    );
  }

  if (infraFailure) return 3;
  if (totalErrors > 0) return 1;
  if (args.flags.get('fail-on-review') === true && totalReview > 0) return 1;
  return 0;
}

function listRules(args: Args): number {
  const rows = deterministicRules.map((r) => ({
    id: r.meta.id,
    title: r.meta.title,
    status: r.meta.status,
    sourceRef: r.meta.sourceRef,
    appliesTo: r.meta.appliesTo,
    fixable: r.meta.fixable,
    inspectsProtectedRegions: r.meta.inspectsProtectedRegions,
    defaultSeverity: r.meta.defaultSeverity,
  }));
  if (args.flags.get('json') === true) {
    process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
    return 0;
  }
  for (const row of rows) {
    process.stdout.write(
      `${row.id.padEnd(32)} ${row.status.padEnd(13)} ${row.fixable ? 'fixable' : '       '} ${row.title}\n`,
    );
  }
  process.stdout.write(`\n${rows.length} rules. All provisional: see docs/DISCLAIMER.md.\n`);
  return 0;
}

function listEvaluators(args: Args): number {
  if (args.flags.get('json') === true) {
    process.stdout.write(`${JSON.stringify(evaluatorDefinitions, null, 2)}\n`);
    return 0;
  }
  for (const e of evaluatorDefinitions) {
    process.stdout.write(`${e.id.padEnd(32)} ${e.title}\n    ${e.description}\n`);
  }
  return 0;
}

async function main(): Promise<number> {
  let args: Args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`${error.message}\n\n${USAGE}`);
      return 2;
    }
    throw error;
  }
  if (args.flags.get('help') === true || args.command === '') {
    process.stdout.write(USAGE);
    return args.command === '' ? 2 : 0;
  }
  switch (args.command) {
    case 'lint':
      return await lint(args);
    case 'rules':
      return listRules(args);
    case 'evaluators':
      return listEvaluators(args);
    default:
      process.stderr.write(`Unknown command "${args.command}".\n\n${USAGE}`);
      return 2;
  }
}

/**
 * Run when this module is the process entry point.
 *
 * An earlier version tested `basename(process.argv[1]).startsWith('main')`, which is false for the
 * installed binary — npm links it as `node_modules/.bin/ste-ai` — so the published CLI parsed its
 * arguments, did nothing and exited 0. Comparing the resolved entry path to this module's own URL
 * is correct for every invocation form: `node dist/cli/main.js`, `npx ste-ai`, and a linked bin.
 */
function isEntryPoint(): boolean {
  if (process.env['STE_AI_CLI'] === '1') return true;
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 2;
    },
  );
}

export { main, parseArgs };
