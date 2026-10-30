import { expect } from 'vitest';
import type { DietVerdict, IngredientVerdict } from './judge-label';

/**
 * For tests: fails unless the product and every ingredient in it has at least one reason, and
 * every reason is at the verdict it explains. Returns the verdict unchanged.
 */
export function expectExplained(result: DietVerdict): DietVerdict {
  expect(result.reasons, 'the product has no reasons').not.toEqual([]);
  const walk = (item: IngredientVerdict, path: string) => {
    expect(item.reasons, `${path} has no reasons`).not.toEqual([]);
    for (const reason of item.reasons) {
      expect(reason.verdict, `${path} has a reason at another verdict`).toBe(item.verdict);
    }
    for (const child of item.children) walk(child, `${path} > ${child.text}`);
  };
  for (const item of result.ingredients) walk(item, item.text);
  return result;
}
