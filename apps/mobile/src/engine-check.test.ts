import { buildRelease, knowledgeBase } from '@isitfoods/engine';
import { describe, expect, it } from 'vitest';

import { checkLabel, SAMPLE_LABEL } from './engine-check';

describe('checkLabel', () => {
  it("reports the bundled ingredient database's release version", () => {
    const check = checkLabel(SAMPLE_LABEL);
    expect(check.version).toBe(buildRelease(knowledgeBase, []).version);
    expect(check.ingredients).toBe(knowledgeBase.ingredients.length);
  });

  it('judges the sample label for every diet, at its default preset', () => {
    expect(checkLabel(SAMPLE_LABEL).results).toEqual([
      { name: 'Vegetarian', verdict: 'cant_confirm' },
      { name: 'Vegan', verdict: 'no' },
      { name: 'Jain · Standard', verdict: 'no' },
    ]);
  });

  it('says Yes to a label with nothing in doubt', () => {
    const verdicts = checkLabel('Water, salt.').results.map((r) => r.verdict);
    expect(verdicts).toEqual(['yes', 'yes', 'yes']);
  });
});
