import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { matchLabel } from '../matcher/match-label';
import { parseLabel } from '../parser/parse-label';
import { judgeLabel, type DietChoice } from './judge-label';
import { expectExplained } from './testing';

// The 30 real US labels the owner reviewed in build plan step 1.8. Every verdict in the file was
// confirmed by the owner, except the ones marked disputed. A change that moves a confirmed verdict
// needs the owner's review: either fix the change, or confirm the new verdict with them and update
// the file.

interface ReviewedLabel {
  fdcId: number;
  kind: string;
  description: string;
  ingredients: string;
  verdicts: Record<string, string>;
  disputed?: { diets: string[]; note: string };
}

const set = JSON.parse(
  readFileSync(new URL('../../../../data/label-review/usda-set-1.json', import.meta.url), 'utf8'),
) as { labels: ReviewedLabel[] };

const DIETS: Record<string, DietChoice> = {
  vegetarian: { diet: 'vegetarian' },
  vegan: { diet: 'vegan' },
  'jain-standard': { diet: 'jain', preset: 'standard' },
  'jain-strict': { diet: 'jain', preset: 'strict' },
};

describe('reviewed real labels (step 1.8)', () => {
  it('has all 30 labels, with a verdict for every diet', () => {
    expect(set.labels).toHaveLength(30);
    for (const label of set.labels) expect(Object.keys(label.verdicts)).toEqual(Object.keys(DIETS));
  });

  for (const label of set.labels) {
    it(`${label.kind}: ${label.description} (FDC ${label.fdcId})`, () => {
      const matched = matchLabel(parseLabel(label.ingredients));
      const confirmed = Object.keys(DIETS).filter((d) => !label.disputed?.diets.includes(d));
      const actual = Object.fromEntries(
        confirmed.map((d) => [d, expectExplained(judgeLabel(matched, DIETS[d]!)).verdict]),
      );
      const expected = Object.fromEntries(confirmed.map((d) => [d, label.verdicts[d]]));
      expect(actual).toEqual(expected);
    });
  }
});
