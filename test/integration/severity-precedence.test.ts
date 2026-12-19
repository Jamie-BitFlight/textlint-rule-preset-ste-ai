import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { z } from 'zod';
import { analyseTextDeterministic } from '../../src/analysis/analyse.js';
import { main } from '../../src/cli/main.js';
import { resolveConfig } from '../../src/core/config.js';
import { buildDiagnostic, defaultDiagnosticSeverity } from '../../src/core/rule.js';
import type { Diagnostic, RuleMetadata } from '../../src/core/types.js';
import { toTextlintSeverity } from '../../src/textlint/adapter.js';

/**
 * Pins the severity precedence documented in `docs/configuration.md` (the "Severity" section).
 * From highest to lowest, the severity of a diagnostic that a rule emits directly comes from:
 *
 * 1. the user's per-rule `rules.<id>.severity`;
 * 2. the rule pack's `rules[].severity`;
 * 3. the user's own `diagnostics.severity.<category>`, when the user set that category;
 * 4. the rule's `RuleMetadata.defaultSeverity`, for its `deterministic-violation` findings;
 * 5. the built-in category default.
 *
 * It also holds the contract from issue #136: the `defaultSeverity` that `ste-ai rules --json`
 * advertises is the severity a real diagnostic carries when nothing overrides it.
 *
 * The order does not cover findings built outside `buildDiagnostic`: the undecided-candidate
 * `review-required` findings in `src/analysis/analyse.ts` and the semantic findings in
 * `src/semantic/analyse.ts`. They read the category severity only, and the last describe block
 * below pins that exception.
 */

afterEach(() => {
  vi.restoreAllMocks();
});

const catalogSchema = z.array(
  z.object({ id: z.string(), defaultSeverity: z.enum(['info', 'warning', 'error']) }),
);

async function catalog(): Promise<ReadonlyMap<string, 'info' | 'warning' | 'error'>> {
  const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  const argv = process.argv;
  process.argv = ['node', 'ste-ai', 'rules', '--json'];
  try {
    await main();
    const text = stdout.mock.calls.map((call) => String(call[0])).join('');
    return new Map(catalogSchema.parse(JSON.parse(text)).map((r) => [r.id, r.defaultSeverity]));
  } finally {
    process.argv = argv;
    stdout.mockRestore();
  }
}

/** A `number-unit-format` finding. The rule advertises `error`, the same as its category default. */
const UNIT_DOC = 'Torque the bolt to 25Nm.\n';
const UNIT_RULE = 'number-unit-format';
/** `unapproved-vocabulary` advertises `error`. */
const VOCAB_DOC = 'Utilise the bracket.\n';

/**
 * No shipped rule declares a `defaultSeverity` below its category default, so the step that lets a
 * rule's own value outrank the category default is pinned on a rule defined here.
 */
const LENIENT_META: RuleMetadata = {
  id: 'lenient-test-rule',
  title: 'Lenient test rule',
  status: 'provisional',
  sourceRef: 'test',
  kind: 'deterministic',
  appliesTo: ['procedural', 'descriptive'],
  defaultSeverity: 'warning',
  fixable: false,
  inspectsProtectedRegions: false,
  description: 'A rule that exists only in this test.',
};
const DRAFT_RANGE = { start: 0, end: 1 };

function lenientSeverity(
  category: Diagnostic['category'],
  config: Record<string, unknown> = {},
): Diagnostic['severity'] {
  const policy = resolveConfig(config).diagnostics;
  return buildDiagnostic(LENIENT_META, policy, { category, message: 'm', range: DRAFT_RANGE })
    .severity;
}

/** One finding from each of six deterministic rules, with no dependence on the repository docs. */
const CATALOG_DOC =
  "Utilise the bracket. Torque the bolt to 25Nm. It isn't ready, and the PTO is off. " +
  'The the cover is open.\n\n- Remove the cover, and then close the door.\n';

function severityOf(text: string, ruleId: string, config: Record<string, unknown> = {}): string {
  const found = analyseTextDeterministic(text, { config }).diagnostics.filter(
    (d) => d.ruleId === ruleId,
  );
  expect(found, `expected a ${ruleId} diagnostic`).not.toHaveLength(0);
  return found[0]!.severity;
}

function categoryPolicy(value: string): Record<string, unknown> {
  return { diagnostics: { severity: { 'deterministic-violation': value } } };
}

function packWith(severity: string): Record<string, unknown> {
  return {
    metadata: {
      id: 'sev-pack',
      name: 'Severity test pack',
      version: '1.0.0',
      authority: 'supplementary',
      licence: 'Test fixture',
      source: 'Authored for this test.',
      conformanceClaim: 'none',
    },
    limits: {
      proceduralMaxGradeLevel: 7,
      descriptiveMaxGradeLevel: 8,
      sentenceReadabilityFloorWords: 20,
      maxNounClusterLength: 3,
      maxSentencesPerProceduralStep: 1,
    },
    dictionary: { approved: [], unapproved: [], preferred: [] },
    contractions: [],
    approvedTechnicalTerms: [],
    rules: [{ ruleId: UNIT_RULE, status: 'provisional', sourceRef: 'test', severity }],
  };
}

describe('the advertised defaultSeverity is the runtime severity (#136)', () => {
  it('matches `ste-ai rules --json` for every deterministic finding in a fixed document', async () => {
    const advertised = await catalog();
    const { diagnostics } = analyseTextDeterministic(CATALOG_DOC, {
      config: { rules: { 'abbreviation-introduction': { enabled: true } } },
    });
    const seen = new Map<string, Set<string>>();
    for (const d of diagnostics) {
      if (d.category !== 'deterministic-violation') continue;
      seen.set(d.ruleId, (seen.get(d.ruleId) ?? new Set()).add(d.severity));
    }
    // The document is this test's own, so these rules fire whatever the repository docs hold.
    expect(Array.from(seen.keys()).toSorted()).toEqual([
      'abbreviation-introduction',
      'no-contractions',
      'no-repeated-words',
      'number-unit-format',
      'one-instruction-per-sentence',
      'unapproved-vocabulary',
    ]);
    for (const [ruleId, severities] of seen) {
      expect([...severities], ruleId).toEqual([advertised.get(ruleId)]);
    }
  });

  it('holds for the rules that real findings come from', async () => {
    const advertised = await catalog();
    expect(advertised.get(UNIT_RULE)).toBe('error');
    expect(severityOf(UNIT_DOC, UNIT_RULE)).toBe('error');
    expect(advertised.get('unapproved-vocabulary')).toBe('error');
    expect(severityOf(VOCAB_DOC, 'unapproved-vocabulary')).toBe('error');
  });

  it('keeps a review-required finding at the category severity, not the rule default', () => {
    // `one-instruction-per-sentence` advertises `error` for its violations. Its comma-joined
    // shape is undecided, so that finding is `review-required` and must not inherit `error`.
    const diagnostics = analyseTextDeterministic('Open the cover, remove the bolt.\n', {
      config: { rules: { 'one-instruction-per-sentence': { adjudicate: false } } },
    }).diagnostics.filter((d: Diagnostic) => d.ruleId === 'one-instruction-per-sentence');
    expect(diagnostics.map((d) => d.category)).toEqual(['review-required']);
    expect(diagnostics[0]?.severity).toBe('info');
  });
});

describe('severity precedence', () => {
  it('rule default beats the built-in category default', () => {
    expect(
      defaultDiagnosticSeverity(
        LENIENT_META,
        resolveConfig({}).diagnostics,
        'deterministic-violation',
      ),
    ).toBe('warning');
  });

  it('an explicit user category policy beats the rule default', () => {
    expect(severityOf(UNIT_DOC, UNIT_RULE, categoryPolicy('info'))).toBe('info');
    expect(lenientSeverity('deterministic-violation', categoryPolicy('info'))).toBe('info');
    // Setting the value the built-in default already has still counts as an explicit choice.
    expect(lenientSeverity('deterministic-violation', categoryPolicy('error'))).toBe('error');
  });

  it('a rule default applies to deterministic violations only', () => {
    expect(lenientSeverity('review-required')).toBe('info');
  });

  it('a pack severity beats the rule default and the user category policy', () => {
    const config = {
      rulePack: packWith('error'),
      diagnostics: { severity: { 'deterministic-violation': 'info' } },
    };
    expect(severityOf(UNIT_DOC, UNIT_RULE, config)).toBe('error');
  });

  it('a user per-rule severity beats the pack severity', () => {
    const config = {
      rulePack: packWith('error'),
      rules: { [UNIT_RULE]: { severity: 'info' } },
    };
    expect(severityOf(UNIT_DOC, UNIT_RULE, config)).toBe('info');
  });

  it('a user per-rule severity beats the user category policy', () => {
    const config = {
      diagnostics: { severity: { 'deterministic-violation': 'error' } },
      rules: { [UNIT_RULE]: { severity: 'warning' } },
    };
    expect(severityOf(UNIT_DOC, UNIT_RULE, config)).toBe('warning');
  });

  it('maps every resulting severity onto the textlint level the adapter reports', () => {
    expect(toTextlintSeverity('error')).toBe(2);
    expect(toTextlintSeverity('warning')).toBe(1);
    expect(toTextlintSeverity('info')).toBe(3);
  });
});

describe('findings outside the precedence order', () => {
  const PASSIVE_DOC = 'The bolt was removed by the technician.\n';

  it('an undecided candidate reports the category severity, whatever the rule overrides say', () => {
    expect(severityOf(PASSIVE_DOC, 'passive-voice-candidate')).toBe('info');
    const perRule = { rules: { 'passive-voice-candidate': { severity: 'error' } } };
    expect(severityOf(PASSIVE_DOC, 'passive-voice-candidate', perRule)).toBe('info');
    const entry = {
      ruleId: 'passive-voice-candidate',
      status: 'provisional',
      sourceRef: 'test',
      severity: 'error',
    };
    const pack = { rulePack: { ...packWith('error'), rules: [entry] } };
    expect(severityOf(PASSIVE_DOC, 'passive-voice-candidate', pack)).toBe('info');
  });

  it('an undecided candidate still follows the category policy', () => {
    const config = {
      diagnostics: { severity: { 'review-required': 'warning' } },
      rules: { 'passive-voice-candidate': { severity: 'error' } },
    };
    expect(severityOf(PASSIVE_DOC, 'passive-voice-candidate', config)).toBe('warning');
  });
});
