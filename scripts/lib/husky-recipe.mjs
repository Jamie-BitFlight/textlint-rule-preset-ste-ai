/**
 * Extracts the Husky recipe that `docs/pre-commit-hooks.md` and `README.md` document: the first
 * fenced `sh` code block whose first line is `# .husky/pre-commit`. The block comes from
 * `@textlint/markdown-to-ast`, not from hand-written fence matching (AGENTS.md, "Never hand-write a
 * parser"). `src/reader/` exports text units, not code blocks, so this calls the parser directly.
 *
 * Usage: node scripts/lib/husky-recipe.mjs <markdown-file>
 *
 * Prints the recipe without its header line and exits 0. Exits 1 when the file has no such block,
 * and 2 on a usage error.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from '@textlint/markdown-to-ast';

export const HUSKY_RECIPE_HEADER = '# .husky/pre-commit';

/** The first `CodeBlock` node, in document order, for which `matches` is true. */
function firstCodeBlock(node, matches) {
  if (node.type === 'CodeBlock' && matches(node)) return node;
  for (const child of node.children ?? []) {
    const found = firstCodeBlock(child, matches);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * The body of the first `sh` code block whose first line is `HUSKY_RECIPE_HEADER`, without that
 * line and with one trailing newline. Undefined when there is no such block, or when it holds only
 * the header.
 */
export function huskyRecipe(markdown) {
  const block = firstCodeBlock(
    parse(markdown),
    (node) => node.lang === 'sh' && node.value.split('\n', 1)[0].trimEnd() === HUSKY_RECIPE_HEADER,
  );
  if (block === undefined) return undefined;
  const rest = block.value.slice(block.value.indexOf('\n') + 1);
  if (!block.value.includes('\n') || rest.trim() === '') return undefined;
  return rest.endsWith('\n') ? rest : rest + '\n';
}

function main(argv) {
  if (argv.length !== 1) {
    console.error('Usage: node scripts/lib/husky-recipe.mjs <markdown-file>');
    return 2;
  }
  const [file] = argv;
  const recipe = huskyRecipe(readFileSync(file, 'utf8'));
  if (recipe === undefined) {
    console.error(file + ": no '" + HUSKY_RECIPE_HEADER + "' sh block found.");
    return 1;
  }
  process.stdout.write(recipe);
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
