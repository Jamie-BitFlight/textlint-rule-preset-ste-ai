import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vite-plus/test';

/**
 * Version couplings that a dependency bump can silently break, asserted instead of ignored.
 *
 * Dependabot used to skip `vite-plus`, `vite` and `vitest` entirely, because a bump of one without
 * the others fails `npm ci`. The skip also hid every release: Vite+ drifted from 0.3 to 1.9 with no
 * pull request at all. Dependabot now proposes the toolchain as one group. A bump that leaves the
 * pins out of step fails here, with the exact versions Vite+ expects, rather than going unseen.
 *
 * The same reasoning covers `@types/node`. Node 22 is the support floor (`engines.node`), and the
 * ambient types describe which Node APIs the code may call. Types newer than the floor let code
 * use an API the floor lacks, and only the Node 22 CI leg would notice, on paths a test reaches.
 * So the types' major version must equal the floor. Raising the floor is the one way to raise it.
 */

const ROOT = resolve(import.meta.dirname, '..', '..');

interface Manifest {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  overrides?: Record<string, string>;
  engines?: Record<string, string>;
}

function manifest(path: string): Manifest {
  const parsed: unknown = JSON.parse(readFileSync(resolve(ROOT, path), 'utf8'));
  if (typeof parsed !== 'object' || parsed === null) throw new Error(`${path} is not an object`);
  return parsed;
}

const project = manifest('package.json');
const vitePlus = manifest('node_modules/vite-plus/package.json');

function majorOf(range: string | undefined): number {
  const match = /(\d+)/u.exec(range ?? '');
  if (match?.[1] === undefined) throw new Error(`no version in "${String(range)}"`);
  return Number(match[1]);
}

describe('toolchain pins match the Vite+ release that owns them', () => {
  const expectedVitest = vitePlus.dependencies?.['vitest'];
  const expectedVite = vitePlus.dependencies?.['vite'];

  it('Vite+ declares the versions it bundles', () => {
    expect(expectedVitest).toBeDefined();
    expect(expectedVite).toBeDefined();
  });

  it('vitest and @vitest/coverage-v8 equal the bundled Vitest', () => {
    expect({
      vitest: project.devDependencies?.['vitest'],
      coverage: project.devDependencies?.['@vitest/coverage-v8'],
      override: project.overrides?.['vitest'],
    }).toEqual({ vitest: expectedVitest, coverage: expectedVitest, override: expectedVitest });
  });

  it('the vite alias equals the bundled vite-plus-core', () => {
    expect({
      vite: project.devDependencies?.['vite'],
      override: project.overrides?.['vite'],
    }).toEqual({ vite: expectedVite, override: expectedVite });
  });
});

describe('ambient Node types match the support floor', () => {
  it('@types/node has the same major version as engines.node', () => {
    expect(majorOf(project.devDependencies?.['@types/node'])).toBe(
      majorOf(project.engines?.['node']),
    );
  });
});
