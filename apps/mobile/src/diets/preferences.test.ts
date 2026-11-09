import { judgeLabel, knowledgeBase as kb, matchLabel, parseLabel } from '@isitfoods/engine';
import { describe, expect, it } from 'vitest';

import {
  alwaysAvoided,
  choosePreset,
  defaultPreferences,
  dietChoices,
  dietName,
  enabledDiets,
  finishOnboarding,
  isCustom,
  readPreferences,
  removeOverride,
  setDietEnabled,
  setOverride,
  setSetting,
  settingValues,
  type Preferences,
} from './preferences';

const jain = kb.diets.find((d) => d.id === 'jain')!;
const vegetarian = kb.diets.find((d) => d.id === 'vegetarian')!;

/** Vegetarian and Jain checked, as the owner would set it up. */
function vegetarianAndJain(): Preferences {
  let prefs = defaultPreferences(kb);
  prefs = setDietEnabled(prefs, 'vegetarian', true);
  prefs = setDietEnabled(prefs, 'jain', true);
  return prefs;
}

/** Each checked diet's verdict for a label, under the preferences. */
function verdicts(prefs: Preferences, text: string): Record<string, string> {
  const label = matchLabel(parseLabel(text));
  return Object.fromEntries(
    dietChoices(prefs, kb).map((choice) => [choice.diet, judgeLabel(label, choice).verdict]),
  );
}

describe('a new install', () => {
  it('has no diets picked, every diet at its first preset, and Can’t confirm counted as No', () => {
    const prefs = defaultPreferences(kb);
    expect(prefs.onboarded).toBe(false);
    expect(enabledDiets(prefs, kb)).toEqual([]);
    expect(prefs.diets.jain).toEqual({ enabled: false, preset: 'standard', settings: {} });
    expect(prefs.diets.vegetarian).toEqual({ enabled: false, preset: 'default', settings: {} });
    expect(prefs.overrides).toEqual([]);
    expect(prefs.treatCantConfirmAsNo).toBe(true);
  });

  it('can’t finish onboarding until a diet is picked', () => {
    const prefs = defaultPreferences(kb);
    expect(() => finishOnboarding(prefs, kb)).toThrow('Pick at least one diet');
    expect(finishOnboarding(vegetarianAndJain(), kb).onboarded).toBe(true);
  });
});

describe('diet choices for the rules engine', () => {
  it('lists the checked diets in the database’s order, with their presets', () => {
    const prefs = setDietEnabled(defaultPreferences(kb), 'jain', true);
    const both = setDietEnabled(prefs, 'vegetarian', true);
    expect(dietChoices(both, kb).map((c) => [c.diet, c.preset])).toEqual([
      ['vegetarian', 'default'],
      ['jain', 'standard'],
    ]);
  });

  it('passes a changed setting to the verdict', () => {
    const prefs = vegetarianAndJain();
    expect(verdicts(prefs, 'Whey, salt.').vegetarian).toBe('cant_confirm');
    const relaxed = setSetting(prefs, kb, 'vegetarian', 'veg_avoid_rennet_byproducts', false);
    expect(verdicts(relaxed, 'Whey, salt.').vegetarian).toBe('yes');
  });

  it('applies an override to every checked diet', () => {
    const prefs = setOverride(vegetarianAndJain(), 'vinegar', 'avoid');
    expect(verdicts(prefs, 'Vinegar, salt.')).toEqual({ vegetarian: 'no', jain: 'no' });
    expect(verdicts(removeOverride(prefs, 'vinegar'), 'Vinegar, salt.')).toEqual({
      vegetarian: 'yes',
      jain: 'yes',
    });
  });
});

describe('presets and settings', () => {
  it('marks Jain as custom once a setting differs from both presets', () => {
    const prefs = setSetting(vegetarianAndJain(), kb, 'jain', 'jain_avoid_beet_sugar', true);
    expect(prefs.diets.jain).toEqual({
      enabled: true,
      preset: 'standard',
      settings: { jain_avoid_beet_sugar: true },
    });
    expect(isCustom(prefs.diets.jain!)).toBe(true);
    expect(dietName(jain, prefs.diets.jain!)).toBe('Jain · Custom');
  });

  it('goes back to the preset when the setting is switched back', () => {
    let prefs = setSetting(vegetarianAndJain(), kb, 'jain', 'jain_avoid_beet_sugar', true);
    prefs = setSetting(prefs, kb, 'jain', 'jain_avoid_beet_sugar', false);
    expect(prefs.diets.jain).toEqual({ enabled: true, preset: 'standard', settings: {} });
    expect(dietName(jain, prefs.diets.jain!)).toBe('Jain · Standard');
  });

  it('becomes Strict when every Strict setting is switched on by hand', () => {
    let prefs = vegetarianAndJain();
    for (const s of jain.settings) {
      if (s.defaults.strict !== s.defaults.standard) {
        prefs = setSetting(prefs, kb, 'jain', s.id, s.defaults.strict!);
      }
    }
    expect(prefs.diets.jain).toEqual({ enabled: true, preset: 'strict', settings: {} });
  });

  it('resets the settings when a preset is picked', () => {
    let prefs = setSetting(vegetarianAndJain(), kb, 'jain', 'jain_avoid_cultured', true);
    prefs = choosePreset(prefs, kb, 'jain', 'strict');
    expect(prefs.diets.jain).toEqual({ enabled: true, preset: 'strict', settings: {} });
    expect(settingValues(jain, prefs.diets.jain!).jain_avoid_yeast_fermented).toBe(true);
    expect(settingValues(jain, prefs.diets.jain!).jain_avoid_cultured).toBe(false);
  });

  it('names a diet with one preset by its label alone', () => {
    const prefs = setSetting(vegetarianAndJain(), kb, 'vegetarian', 'veg_avoid_eggs', false);
    expect(isCustom(prefs.diets.vegetarian!)).toBe(true);
    expect(dietName(vegetarian, prefs.diets.vegetarian!)).toBe('Vegetarian');
  });

  it('refuses diets, presets and settings the database doesn’t have', () => {
    const prefs = vegetarianAndJain();
    expect(() => setDietEnabled(prefs, 'pescatarian', true)).toThrow('Unknown diet');
    expect(() => choosePreset(prefs, kb, 'jain', 'relaxed')).toThrow('Unknown preset');
    expect(() => setSetting(prefs, kb, 'vegan', 'veg_avoid_eggs', false)).toThrow(
      'Unknown setting',
    );
  });
});

describe('overrides', () => {
  it('changes an existing override in place rather than adding a second', () => {
    let prefs = setOverride(vegetarianAndJain(), 'vinegar', 'avoid');
    prefs = setOverride(prefs, 'whey', 'allow');
    prefs = setOverride(prefs, 'vinegar', 'allow');
    expect(prefs.overrides).toEqual([
      { ingredient: 'vinegar', override: 'allow' },
      { ingredient: 'whey', override: 'allow' },
    ]);
  });
});

describe('saved preferences', () => {
  it('read back as they were saved', () => {
    let prefs = finishOnboarding(vegetarianAndJain(), kb);
    prefs = setSetting(prefs, kb, 'jain', 'jain_avoid_butter', true);
    prefs = setOverride(prefs, 'vinegar', 'avoid');
    prefs = { ...prefs, treatCantConfirmAsNo: false };
    expect(readPreferences(JSON.parse(JSON.stringify(prefs)), kb)).toEqual(prefs);
  });

  it('start over when there’s nothing usable', () => {
    for (const saved of [null, undefined, 'x', [], {}, { version: 2, onboarded: true }]) {
      expect(readPreferences(saved, kb)).toEqual(defaultPreferences(kb));
    }
  });

  it('drop what the ingredient database no longer has', () => {
    const saved = {
      version: 1,
      onboarded: true,
      diets: {
        jain: {
          enabled: true,
          preset: 'relaxed',
          settings: { jain_avoid_butter: true, jain_avoid_gone: true, jain_avoid_honey: 'no' },
        },
        pescatarian: { enabled: true, preset: 'default', settings: {} },
      },
      overrides: [
        { ingredient: 'vinegar', override: 'avoid' },
        { ingredient: 'vinegar', override: 'allow' },
        { ingredient: 'unicorn_dust', override: 'allow' },
        { ingredient: 'whey', override: 'maybe' },
      ],
      treatCantConfirmAsNo: 'yes',
    };
    const prefs = readPreferences(saved, kb);
    expect(prefs.diets.jain).toEqual({
      enabled: true,
      preset: 'standard',
      settings: { jain_avoid_butter: true },
    });
    expect(prefs.diets).not.toHaveProperty('pescatarian');
    expect(prefs.overrides).toEqual([{ ingredient: 'vinegar', override: 'avoid' }]);
    expect(prefs.treatCantConfirmAsNo).toBe(true);
    expect(prefs.onboarded).toBe(true);
    expect(() =>
      dietChoices(prefs, kb).map((c) => judgeLabel(matchLabel(parseLabel('Salt')), c)),
    ).not.toThrow();
  });

  it('go back to the first-run screen when no saved diet is left', () => {
    const saved = { version: 1, onboarded: true, diets: { pescatarian: { enabled: true } } };
    expect(readPreferences(saved, kb).onboarded).toBe(false);
  });
});

describe('always avoided', () => {
  it('names what each diet always excludes, in the database’s words', () => {
    expect(alwaysAvoided(vegetarian, kb)).toBe(
      'meat, fish & slaughter by-products and insects killed in production',
    );
    expect(alwaysAvoided(jain, kb)).toBe(
      'meat, fish & slaughter by-products; eggs; insects killed in production; roots, bulbs, ' +
        'tubers & sprouts; mushrooms & other fungi; and alcohol',
    );
  });
});
