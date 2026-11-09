import { buildRelease, knowledgeBase as kb } from '@isitfoods/engine';
import { describe, expect, it } from 'vitest';

import {
  defaultPreferences,
  setDietEnabled,
  setOverride,
  setSetting,
  type Preferences,
} from './diets/preferences';
import { checkLabel, SAMPLE_LABEL } from './engine-check';

/** Every diet checked, at its default preset. */
function allDiets(): Preferences {
  return kb.diets.reduce((p, d) => setDietEnabled(p, d.id, true), defaultPreferences(kb));
}

describe('checkLabel', () => {
  it("reports the bundled ingredient database's release version", () => {
    const check = checkLabel(allDiets(), SAMPLE_LABEL);
    expect(check.version).toBe(buildRelease(kb, []).version);
    expect(check.ingredients).toBe(kb.ingredients.length);
  });

  it('judges the sample label for every checked diet', () => {
    expect(checkLabel(allDiets(), SAMPLE_LABEL).results).toEqual([
      { name: 'Vegetarian', verdict: 'cant_confirm' },
      { name: 'Vegan', verdict: 'no' },
      { name: 'Jain · Standard', verdict: 'no' },
    ]);
  });

  it('says Yes to a label with nothing in doubt', () => {
    const verdicts = checkLabel(allDiets(), 'Water, salt.').results.map((r) => r.verdict);
    expect(verdicts).toEqual(['yes', 'yes', 'yes']);
  });

  it('uses only the checked diets, with their settings and overrides', () => {
    let prefs = setDietEnabled(defaultPreferences(kb), 'jain', true);
    prefs = setSetting(prefs, kb, 'jain', 'jain_avoid_yeast_fermented', true);
    expect(checkLabel(prefs, 'Water, salt.').results).toEqual([
      { name: 'Jain · Custom', verdict: 'yes' },
    ]);
    expect(checkLabel(setOverride(prefs, 'salt', 'avoid'), 'Water, salt.').results).toEqual([
      { name: 'Jain · Custom', verdict: 'no' },
    ]);
  });
});
