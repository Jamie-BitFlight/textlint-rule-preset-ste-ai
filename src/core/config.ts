import * as nodePath from 'node:path';
import { z } from 'zod';
import type { DiagnosticCategory, Severity } from './types.js';

export const severitySchema = z.enum(['info', 'warning', 'error']);

/**
 * Every object in this configuration is strict: an unrecognised key is an error, not something to
 * drop quietly.
 *
 * A stripped key is the worst possible outcome for a policy file. `diagnostics.severity` keyed on a
 * misspelt category, a mistyped `semantic` timeout, a rule id that does not exist — each of those
 * parsed successfully and then applied nothing, so the operator read their own file as proof of a
 * setting the linter had already discarded. Rejecting the key names the mistake at the boundary
 * where it can still be fixed.
 *
 * The one deliberate exception is {@link ruleUserConfigSchema}, whose catch-all is documented there.
 */

/** How each diagnostic category is surfaced. Configurable per category. */
export const diagnosticPolicySchema = z.strictObject({
  /**
   * When false, heuristic candidates that were never adjudicated are dropped instead of being
   * reported as `review-required`. Deterministic violations are unaffected.
   */
  reportReviewRequired: z.boolean().default(true),
  /**
   * Per-category severity the user chose. A category left out is *unset*, not filled with its
   * built-in default: an unset `deterministic-violation` lets each rule's own
   * `RuleMetadata.defaultSeverity` apply, while a value the user wrote always wins over it. Read
   * the effective value through {@link categorySeverity}, never straight off this object.
   */
  severity: z
    .strictObject({
      'deterministic-violation': severitySchema.optional(),
      'probable-semantic-violation': severitySchema.optional(),
      'review-required': severitySchema.optional(),
      'suppressed-low-confidence': severitySchema.optional(),
      'infrastructure-failure': severitySchema.optional(),
    })
    .prefault({}),
  /** Report suppressed low-confidence verdicts. Off by default: they are noise for most runs. */
  reportSuppressed: z.boolean().default(false),
  /**
   * What happens when the semantic service cannot be reached or returns unusable output.
   *
   * - `notice` — emit one `infrastructure-failure` diagnostic per run and no semantic findings.
   * - `silent` — emit nothing. Only safe when the caller checks the returned notices itself.
   * - `error`  — emit the notice at `error` severity so the run fails.
   *
   * A failure is never converted into "compliant": no policy suppresses the fact that
   * adjudication did not happen except `silent`, which requires the caller to read notices.
   */
  onSemanticServiceFailure: z.enum(['notice', 'silent', 'error']).default('notice'),
});

export type DiagnosticPolicy = z.output<typeof diagnosticPolicySchema>;

/** The built-in severity of each category, used when the user set none. */
export const CATEGORY_DEFAULT_SEVERITY: Readonly<Record<DiagnosticCategory, Severity>> = {
  'deterministic-violation': 'error',
  'probable-semantic-violation': 'warning',
  'review-required': 'info',
  'suppressed-low-confidence': 'info',
  'infrastructure-failure': 'warning',
};

/**
 * The severity of a category: the user's `diagnostics.severity` entry, else the built-in default.
 *
 * Rule diagnostics add one step in between, see `buildDiagnostic` in `./rule.ts`.
 */
export function categorySeverity(policy: DiagnosticPolicy, category: DiagnosticCategory): Severity {
  return policy.severity[category] ?? CATEGORY_DEFAULT_SEVERITY[category];
}

export const autofixPolicySchema = z.strictObject({
  enabled: z.boolean().default(true),
  /**
   * Accept fixes that were gated by a semantic meaning-preservation evaluation. Off by default:
   * enabling it means trusting a model verdict to authorise a source rewrite.
   */
  allowSemanticFixes: z.boolean().default(false),
  /**
   * Apply fixes inside `note`, `caution`, `warning` and `danger` admonitions. Off by default: a
   * safety notice should change only with a person reading the edit. The finding and its
   * suggestion are reported either way; only the automatic edit is withheld. Set it per file with
   * `overrides`.
   */
  allowInAdmonitions: z.boolean().default(false),
  /**
   * Minimum model-reported confidence from the independent rewrite-equivalence gate before a
   * semantic fix may be attached. Deliberately stricter than the diagnostic threshold: reporting a
   * finding and mutating a source file are different levels of trust.
   */
  minimumSemanticFixConfidence: z.number().min(0).max(1).default(0.9),
});

export type AutofixPolicy = z.output<typeof autofixPolicySchema>;

export const suppressionPolicySchema = z.strictObject({
  /**
   * Inline directives are honoured. When false the document is not scanned at all: no directive
   * is parsed, no record is produced and no suppression notice is emitted.
   */
  enabled: z.boolean().default(true),
  /**
   * Permit an inline directive to withhold a finding inside a danger, warning or caution
   * admonition. Off by default, and every such suppression is recorded either way.
   */
  allowInAdmonitions: z.boolean().default(false),
});

export type SuppressionPolicy = z.output<typeof suppressionPolicySchema>;

/** Which fenced code blocks are read as prose. */
export const codeBlockPolicySchema = z.strictObject({
  /**
   * Fence languages whose body is linted as prose, matched case-insensitively against the fence
   * language that the Markdown parser reports (```markdown → `markdown`). `*` matches every fence.
   * Empty by default: fenced code is never read as prose unless a language is listed here. Only a
   * top-level fence with no indentation is read. A fence inside a blockquote or a list item stays
   * protected. Set it per file with `overrides`.
   */
  scanLanguages: z.array(z.string().min(1)).default([]),
});

export type CodeBlockPolicy = z.output<typeof codeBlockPolicySchema>;

export const semanticConfigSchema = z.strictObject({
  enabled: z.boolean().default(false),
  /** llama.cpp server base URL. The OpenAI-compatible `/v1/chat/completions` route is used. */
  endpoint: z.string().default('http://127.0.0.1:8080'),
  /** Model identifier recorded in every trace. llama.cpp ignores it when one model is loaded. */
  model: z.string().default('local-ste-adjudicator'),
  apiKey: z.string().optional(),
  promptVersion: z.string().default('v1'),
  maxConcurrency: z.number().int().min(1).max(32).default(2),
  requestTimeoutMs: z.number().int().min(100).max(600_000).default(20_000),
  /** Retries for transport faults only. Invalid output is never retried by this setting. */
  maxTransportRetries: z.number().int().min(0).max(5).default(2),
  /**
   * One bounded re-ask when a response fails schema validation. The repair prompt restates the
   * schema and nothing else. Zero disables repair entirely.
   */
  maxRepairAttempts: z.number().int().min(0).max(1).default(1),
  cache: z.boolean().default(true),
  temperature: z.number().min(0).max(2).default(0),
  maxOutputTokens: z.number().int().min(64).max(4096).default(512),
  /** Emit a structured trace line per request to the configured trace sink. */
  trace: z.boolean().default(false),
  /**
   * Minimum model-reported confidence for a `violation` verdict to become a diagnostic, per
   * evaluator id. Below the threshold the verdict becomes `suppressed-low-confidence`.
   *
   * These are decision thresholds owned by the operator. They are deliberately kept separate
   * from the model's self-reported number, which is not a calibrated probability.
   */
  confidenceThresholds: z.record(z.string(), z.number().min(0).max(1)).default({}),
  defaultConfidenceThreshold: z.number().min(0).max(1).default(0.7),
  /** Evaluators to run. Empty means every evaluator that has candidates. */
  evaluators: z.array(z.string()).default([]),
});

export type SemanticConfig = z.output<typeof semanticConfigSchema>;

/**
 * Per-rule user options.
 *
 * The catch-all is deliberate and must stay. Every rule declares its own `optionsSchema`, and the
 * runner validates the merged options against it (`src/core/runner.ts`), emitting a
 * `rule-options-invalid` notice when they do not fit. This schema therefore cannot know which keys
 * are legitimate — making it strict would reject every rule-specific option in existence, and would
 * move option validation away from the only place that knows the answer.
 *
 * The rule *ids* are still checked: the runner emits an `unknown-rule-id` notice for a key here that
 * names no registered rule.
 */
export const ruleUserConfigSchema = z
  .object({
    enabled: z.boolean().optional(),
    severity: severitySchema.optional(),
  })
  .catchall(z.unknown());

/**
 * Settings for the files that match `files` and do not match `ignores`.
 *
 * Every other key is a top-level setting, merged over the base configuration for a matching file.
 * Objects merge key by key; arrays and scalar values replace. Later entries win. `rulePack`,
 * `trustedRulePackIds` and `overrides` cannot be set per file. The merged result is validated with
 * the same strict schema as the base configuration, for every entry, whether or not a file matches
 * it.
 */
export const configOverrideSchema = z
  .object({
    /** Glob patterns, matched against the file path relative to the config base directory. */
    files: z.array(z.string().min(1)).min(1),
    /** Glob patterns for files to leave out, even when `files` matches them. */
    ignores: z.array(z.string().min(1)).default([]),
  })
  .catchall(z.unknown());

export type ConfigOverride = z.output<typeof configOverrideSchema>;

/** Keys an override may not set. A rule pack and its trust are decided once, for every file. */
const NON_OVERRIDABLE_KEYS = ['rulePack', 'trustedRulePackIds', 'overrides'] as const;

export const steAiConfigSchema = z.strictObject({
  /**
   * Path to an authorised rule pack JSON file, or an inline pack object. When absent the bundled
   * provisional pack is used and every diagnostic is marked provisional.
   */
  rulePack: z.union([z.string(), z.record(z.string(), z.unknown())]).optional(),
  /**
   * Packs the operator has decided to trust, by `metadata.id`.
   *
   * Schema validation proves a pack's *shape*, never its *authority*. Any JSON file can declare
   * `authority: "normative"`, so an imported pack is untrusted by default and its self-declared
   * authority is reported as supplier-declared metadata only. A pack must be named here before the
   * linter treats its authority as application-verified.
   */
  trustedRulePackIds: z.array(z.string()).default([]),
  /** Project terminology protected as literal names. */
  approvedTerms: z.array(z.string()).default([]),
  /** Extra regular expressions protected as identifiers. */
  extraProtectedPatterns: z.array(z.string()).default([]),
  extraImperativeVerbs: z.array(z.string()).default([]),
  autofix: autofixPolicySchema.prefault({}),
  codeBlocks: codeBlockPolicySchema.prefault({}),
  semantic: semanticConfigSchema.prefault({}),
  diagnostics: diagnosticPolicySchema.prefault({}),
  suppressions: suppressionPolicySchema.prefault({}),
  /** Per-rule options, keyed by bare rule id (for example `sentence-length-procedural`). */
  rules: z.record(z.string(), ruleUserConfigSchema).prefault({}),
  /** Per-file settings. See {@link configOverrideSchema}. */
  overrides: z.array(configOverrideSchema).default([]),
});

export type SteAiConfig = z.output<typeof steAiConfigSchema>;
export type SteAiConfigInput = z.input<typeof steAiConfigSchema>;

/** Thrown when the shared configuration does not validate. Names every offending key by path. */
export class SteAiConfigError extends Error {
  readonly issues: readonly { readonly path: string; readonly message: string }[];

  constructor(issues: readonly { readonly path: string; readonly message: string }[]) {
    super(
      `Invalid ste-ai configuration:\n${issues.map((i) => `  ${i.path}: ${i.message}`).join('\n')}`,
    );
    this.name = 'SteAiConfigError';
    this.issues = issues;
  }
}

/**
 * Formatted rather than raw: a `ZodError`'s own message is a JSON dump of its issue list, and the
 * one thing the reader of a rejected config file needs — which key, where — is the hardest part of
 * it to find. The shape matches the runner's `rule-options-invalid` notice for the same reason.
 */
export function formatConfigIssues(
  error: z.ZodError,
): readonly { readonly path: string; readonly message: string }[] {
  return error.issues.map((issue) => ({
    path: issue.path.map((segment) => String(segment)).join('.') || '<root>',
    message: issue.message,
  }));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Objects merge key by key; every other value, arrays included, replaces. */
function mergeSettings(
  base: Record<string, unknown>,
  over: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(over)) {
    const current = out[key];
    out[key] =
      isPlainObject(current) && isPlainObject(value) ? mergeSettings(current, value) : value;
  }
  return out;
}

function overrideSettings(override: Record<string, unknown>): Record<string, unknown> {
  const { files: _files, ignores: _ignores, ...settings } = override;
  return settings;
}

function withoutOverrides(input: Record<string, unknown>): Record<string, unknown> {
  const { overrides: _overrides, ...rest } = input;
  return rest;
}

export function resolveConfig(input: unknown): SteAiConfig {
  const result = steAiConfigSchema.safeParse(input ?? {});
  if (!result.success) throw new SteAiConfigError(formatConfigIssues(result.error));
  // An override is checked whether or not any file matches it, so a mistake in one is reported on
  // the first run, not on the first file that happens to match.
  const base = isPlainObject(input) ? withoutOverrides(input) : {};
  const issues: { readonly path: string; readonly message: string }[] = [];
  result.data.overrides.forEach((override, index) => {
    const settings = overrideSettings(override);
    for (const key of NON_OVERRIDABLE_KEYS) {
      if (key in settings) {
        issues.push({ path: `overrides.${index}.${key}`, message: 'cannot be set per file' });
      }
    }
    const merged = steAiConfigSchema.safeParse(mergeSettings(base, settings));
    if (!merged.success) {
      for (const issue of formatConfigIssues(merged.error)) {
        issues.push({ path: `overrides.${index}.${issue.path}`, message: issue.message });
      }
    }
  });
  if (issues.length > 0) throw new SteAiConfigError(issues);
  return result.data;
}

/**
 * The configuration for one file: the base configuration with every matching override merged over
 * it, in order.
 *
 * `filePath` is matched relative to `baseDir`, with `/` separators. Without a path, or without
 * overrides, the base configuration is returned unchanged.
 */
export function resolveConfigForFile(
  input: unknown,
  filePath: string | undefined,
  baseDir: string,
): SteAiConfig {
  const config = resolveConfig(input);
  if (filePath === undefined || config.overrides.length === 0) return config;
  if (typeof nodePath.matchesGlob !== 'function') {
    throw new SteAiConfigError([
      { path: 'overrides', message: 'per-file overrides need Node.js 22.5 or later' },
    ]);
  }
  const relative = nodePath
    .relative(baseDir, nodePath.resolve(baseDir, filePath))
    .split(nodePath.sep)
    .join('/');
  // `relative` never starts with `./`, and `path.matchesGlob` does not remove one from a pattern, so
  // `./docs/**` would match no file at all. A leading `./` names the base directory: remove it.
  const matches = (patterns: readonly string[]): boolean =>
    patterns.some((pattern) => nodePath.matchesGlob(relative, pattern.replace(/^(?:\.\/)+/, '')));
  const applicable = config.overrides.filter(
    (override) => matches(override.files) && !matches(override.ignores),
  );
  if (applicable.length === 0) return config;
  const base = isPlainObject(input) ? withoutOverrides(input) : {};
  const merged = applicable.reduce(
    (settings, override) => mergeSettings(settings, overrideSettings(override)),
    base,
  );
  return { ...steAiConfigSchema.parse(merged), overrides: config.overrides };
}
