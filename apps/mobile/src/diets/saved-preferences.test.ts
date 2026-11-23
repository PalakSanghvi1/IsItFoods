/**
 * The saved diet choices stay the source of truth when the ingredient database changes under
 * them (build plan step 4.8b): a release that lacks something never erases the shopper's choice.
 */
import { knowledgeBase as kb, type KnowledgeBase } from '@isitfoods/engine';
import { describe, expect, it } from 'vitest';

import {
  defaultPreferences,
  preferencesToSave,
  readPreferences,
  setDietEnabled,
  setOverride,
  setTreatCantConfirmAsNo,
} from './preferences';

/** A release without gelatin, as one that dropped or renamed it would be. */
const withoutGelatin: KnowledgeBase = {
  ...kb,
  ingredients: kb.ingredients.filter((i) => i.id !== 'gelatin'),
};

/** A release without the vegan diet. */
const withoutVegan: KnowledgeBase = { ...kb, diets: kb.diets.filter((d) => d.id !== 'vegan') };

function saved() {
  let prefs = setDietEnabled(defaultPreferences(kb), 'vegetarian', true);
  prefs = setDietEnabled(prefs, 'vegan', true);
  prefs = setOverride(prefs, 'gelatin', 'avoid');
  prefs = setOverride(prefs, 'natural_flavors', 'allow');
  return { ...prefs, onboarded: true };
}

describe('preferencesToSave', () => {
  it('keeps an override for an ingredient the database in use lacks', () => {
    const before = saved();
    const shown = readPreferences(before, withoutGelatin);
    expect(shown.overrides.map((o) => o.ingredient)).toEqual(['natural_flavors']);

    // The shopper changes something while that release is in use.
    const changed = setTreatCantConfirmAsNo(shown, false);
    const toSave = preferencesToSave(changed, before, withoutGelatin);
    expect(toSave.treatCantConfirmAsNo).toBe(false);

    // A later release has gelatin again, and the "Always avoid" is back.
    const again = readPreferences(JSON.parse(JSON.stringify(toSave)), kb);
    expect(again.overrides).toEqual([
      { ingredient: 'natural_flavors', override: 'allow' },
      { ingredient: 'gelatin', override: 'avoid' },
    ]);
    expect(again.treatCantConfirmAsNo).toBe(false);
  });

  it('keeps a diet the database in use lacks, with its choices', () => {
    const before = saved();
    const shown = readPreferences(before, withoutVegan);
    expect(shown.diets.vegan).toBeUndefined();
    const toSave = preferencesToSave(shown, before, withoutVegan);
    expect(readPreferences(toSave, kb).diets.vegan?.enabled).toBe(true);
  });

  it('keeps a preset the database in use lacks while the shopper changes something else', () => {
    const before = saved();
    const strict = { ...setDietEnabled(before, 'jain', true), diets: { ...before.diets } };
    strict.diets.jain = { enabled: true, preset: 'strict', settings: {} };
    const withoutStrict: KnowledgeBase = {
      ...kb,
      diets: kb.diets.map((d) =>
        d.id === 'jain' ? { ...d, presets: d.presets.filter((p) => p !== 'strict') } : d,
      ),
    };
    const shown = readPreferences(strict, withoutStrict);
    expect(shown.diets.jain?.preset).toBe('standard');
    const toSave = preferencesToSave(setTreatCantConfirmAsNo(shown, false), strict, withoutStrict);
    expect(readPreferences(toSave, kb).diets.jain).toEqual({
      enabled: true,
      preset: 'strict',
      settings: {},
    });
    // A diet the shopper did change is saved as changed.
    const unticked = preferencesToSave(setDietEnabled(shown, 'jain', false), strict, withoutStrict);
    expect(unticked.diets.jain?.enabled).toBe(false);
  });

  it('drops an override the shopper removed, for an ingredient the database has', () => {
    const before = saved();
    const shown = readPreferences(before, kb);
    const removed = {
      ...shown,
      overrides: shown.overrides.filter((o) => o.ingredient !== 'gelatin'),
    };
    expect(preferencesToSave(removed, before, kb).overrides).toEqual([
      { ingredient: 'natural_flavors', override: 'allow' },
    ]);
  });

  it('saves the new choices as they are when nothing usable was saved', () => {
    const next = setDietEnabled(defaultPreferences(kb), 'jain', true);
    expect(preferencesToSave(next, null, kb)).toBe(next);
    expect(preferencesToSave(next, { version: 2 }, kb)).toBe(next);
  });
});
