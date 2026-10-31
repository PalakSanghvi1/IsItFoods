import { describe, expect, it } from 'vitest';
import labelTest from '../../../../data/label-test/labels.json';
import { judgeLabel, type DietChoice } from '../judge/judge-label';
import { expectExplained } from '../judge/testing';
import { matchLabel, type MatchedIngredient } from '../matcher/match-label';
import { parseLabel } from './parse-label';

// The owner's label test set (build plan step 0.4): real labels typed out exactly as printed and
// checked against their photos. Every list must parse into its allergen statements, and every
// ingredient on it must be in the database. A parent whose own name isn't, like a brand-named
// blend, is fine when its sub-ingredients are listed, because they decide it.

interface TestLabel {
  id: string;
  text: string;
  contains: string[];
  mayContain: string[];
}

const set = labelTest as { labels: TestLabel[] };

const DIETS: DietChoice[] = [
  { diet: 'vegetarian' },
  { diet: 'vegan' },
  { diet: 'jain', preset: 'standard' },
  { diet: 'jain', preset: 'strict' },
];

/** The ingredients with nothing listed under them that the database doesn't know. */
function unknownLeaves(items: MatchedIngredient[]): string[] {
  return items.flatMap((i) =>
    i.children.length > 0
      ? unknownLeaves(i.children)
      : i.status === 'unknown' || i.status === 'partial'
        ? [i.text]
        : [],
  );
}

describe('the label test set (step 0.4)', () => {
  for (const label of set.labels) {
    it(label.id, () => {
      const parsed = parseLabel(label.text);
      expect(parsed.contains).toEqual(label.contains);
      expect(parsed.mayContain).toEqual(label.mayContain);
      const matched = matchLabel(parsed);
      expect(unknownLeaves(matched.ingredients)).toEqual([]);
      for (const choice of DIETS) {
        expect(expectExplained(judgeLabel(matched, choice)).verdict).not.toBe('incomplete');
      }
    });
  }
});
