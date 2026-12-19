import { execFileSync } from 'node:child_process';
import { join, relative } from 'node:path';

/**
 * The staged prose that `ste-ai lint --staged` lints: what `git commit` records, read from the index.
 *
 * Nothing here reads the working tree or copies a file. Each blob is read with `git cat-file`, and
 * each file keeps its real path, relative to the working directory the CLI runs from. Configuration
 * discovery, `STE_AI_CONFIG`, `rulePack` and `overrides` then resolve exactly as they do for a bare
 * `ste-ai lint <path>` from the same directory, because they are the same code with the same inputs.
 */

/** One staged file: its path, relative to the working directory, and its index content. */
export interface StagedSource {
  readonly file: string;
  readonly text: string;
}

/** A staged file that matched but is not linted, with the reason printed on stderr. */
export interface SkippedStagedFile {
  readonly file: string;
  readonly reason: string;
}

export interface StagedSelection {
  readonly sources: readonly StagedSource[];
  readonly skipped: readonly SkippedStagedFile[];
}

/** The pathspecs the hook covers. Git matches them, so a staged `docs/a.md` matches `*.md`. */
export const STAGED_PATHSPECS = ['*.md', '*.txt'] as const;

const REGULAR_FILE_MODES = new Set(['100644', '100755']);
const SYMLINK_MODE = '120000';

/** Runs git and returns its stdout. A failure throws an `Error` whose message is git's own stderr. */
function git(args: readonly string[], cwd: string): Buffer {
  try {
    return execFileSync('git', [...args], {
      cwd,
      maxBuffer: 1024 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    if (error instanceof Error && 'stderr' in error && Buffer.isBuffer(error.stderr)) {
      const stderr = error.stderr.toString('utf8').trim();
      if (stderr.length > 0) throw new Error(stderr, { cause: error });
    }
    throw error;
  }
}

function splitNul(output: Buffer): string[] {
  return output
    .toString('utf8')
    .split('\0')
    .filter((entry) => entry.length > 0);
}

/**
 * The staged `*.md` and `*.txt` files that were added, copied, modified or renamed, in the order git
 * lists them. A staged symlink (mode 120000) is skipped: its blob holds the link target, not prose.
 * Any other non-regular entry, such as a submodule, is skipped the same way.
 *
 * Throws when `cwd` is not inside a git working tree.
 */
export function stagedProse(cwd: string = process.cwd()): StagedSelection {
  const top = git(['rev-parse', '--show-toplevel'], cwd).toString('utf8').trim();
  const names = splitNul(
    git(
      ['diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR', '--', ...STAGED_PATHSPECS],
      top,
    ),
  );
  if (names.length === 0) return { sources: [], skipped: [] };

  // `git ls-files --stage` prints `<mode> <object> <stage>\t<path>` for each index entry. The
  // `:(literal)` magic keeps a name that holds a glob character from matching any other file.
  const entries = new Map<string, { mode: string; object: string }>();
  for (const line of splitNul(
    git(['ls-files', '--stage', '-z', '--', ...names.map((name) => `:(literal)${name}`)], top),
  )) {
    const tab = line.indexOf('\t');
    const [mode = '', object = '', stage = ''] = line.slice(0, tab).split(' ');
    if (stage === '0') entries.set(line.slice(tab + 1), { mode, object });
  }

  const sources: StagedSource[] = [];
  const skipped: SkippedStagedFile[] = [];
  for (const name of names) {
    const file = relative(cwd, join(top, name));
    const entry = entries.get(name);
    if (entry === undefined) continue;
    if (entry.mode === SYMLINK_MODE) {
      skipped.push({ file, reason: 'a symlink' });
    } else if (!REGULAR_FILE_MODES.has(entry.mode)) {
      skipped.push({ file, reason: `not a regular file (mode ${entry.mode})` });
    } else {
      sources.push({ file, text: git(['cat-file', 'blob', entry.object], top).toString('utf8') });
    }
  }
  return { sources, skipped };
}
