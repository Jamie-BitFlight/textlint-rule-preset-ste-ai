/**
 * Hand-written type declarations for `husky-recipe.mjs`, so a test importing it gets real types
 * instead of TypeScript's implicit `any` for an untyped `.mjs` module.
 */

export const HUSKY_RECIPE_HEADER: string;
export function huskyRecipe(markdown: string): string | undefined;
