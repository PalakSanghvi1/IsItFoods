/**
 * The shopper's diet choices, as the My diets screen edits them and the phone saves them (build
 * plan step 4.2). Plain TypeScript with no React Native imports, so the tests run it in Node.
 *
 * Saved choices are read back against the ingredient database the app has now, which a new
 * release can change. Anything the database no longer has is dropped, because the rules engine
 * refuses unknown diets, settings and ingredients.
 */
import type { Diet, DietChoice, KnowledgeBase, Override } from '@isitfoods/engine';

export interface DietPreference {
  /** Whether products are checked for this diet. */
  enabled: boolean;
  /** One of the diet's presets. */
  preset: string;
  /**
   * Settings the shopper changed from the preset's defaults, by setting id. Empty whenever the
   * settings match a preset exactly, which then becomes the preset.
   */
  settings: Record<string, boolean>;
}

export interface IngredientOverride {
  /** An ingredient id from the ingredient database. */
  ingredient: string;
  override: Override;
}

export interface Preferences {
  version: 1;
  /** Set once the shopper has picked their diets on the first-run screen. */
  onboarded: boolean;
  /** By diet id, for every diet in the ingredient database, whether it's checked or not. */
  diets: Record<string, DietPreference>;
  /** The shopper's own exceptions, for every diet they check, in the order they were added. */
  overrides: IngredientOverride[];
  /**
   * A "Can't confirm" still reads "Can't confirm", but doesn't count as safe in filters and lists
   * (docs/diet-definitions.md, app-wide settings).
   */
  treatCantConfirmAsNo: boolean;
}

/** A new install: no diets picked yet, every diet at its first preset. */
export function defaultPreferences(kb: KnowledgeBase): Preferences {
  return {
    version: 1,
    onboarded: false,
    diets: Object.fromEntries(
      kb.diets.map((d) => [d.id, { enabled: false, preset: d.presets[0]!, settings: {} }]),
    ),
    overrides: [],
    treatCantConfirmAsNo: true,
  };
}

/** Reads saved preferences back, keeping only what the ingredient database still has. */
export function readPreferences(saved: unknown, kb: KnowledgeBase): Preferences {
  const prefs = defaultPreferences(kb);
  if (!isObject(saved) || saved.version !== 1) return prefs;

  const diets = isObject(saved.diets) ? saved.diets : {};
  for (const diet of kb.diets) {
    const s = diets[diet.id];
    if (!isObject(s)) continue;
    const preset =
      typeof s.preset === 'string' && diet.presets.includes(s.preset) ? s.preset : diet.presets[0]!;
    const values = presetValues(diet, preset);
    const changed = isObject(s.settings) ? s.settings : {};
    for (const setting of diet.settings) {
      const value = changed[setting.id];
      if (typeof value === 'boolean') values[setting.id] = value;
    }
    prefs.diets[diet.id] = { enabled: s.enabled === true, ...fromValues(diet, preset, values) };
  }

  const known = new Set(kb.ingredients.map((i) => i.id));
  for (const o of Array.isArray(saved.overrides) ? saved.overrides : []) {
    if (!isObject(o) || typeof o.ingredient !== 'string' || !known.has(o.ingredient)) continue;
    if (o.override !== 'allow' && o.override !== 'avoid') continue;
    if (prefs.overrides.some((p) => p.ingredient === o.ingredient)) continue;
    prefs.overrides.push({ ingredient: o.ingredient, override: o.override });
  }

  if (typeof saved.treatCantConfirmAsNo === 'boolean') {
    prefs.treatCantConfirmAsNo = saved.treatCantConfirmAsNo;
  }
  // Finished only while a diet is still checked: a release that drops a diet could leave none.
  prefs.onboarded = saved.onboarded === true && enabledDiets(prefs, kb).length > 0;
  return prefs;
}

/**
 * What to save after the shopper changes something: the new preferences, plus whatever the saved
 * ones hold that the ingredient database in use doesn't have, such as an override for an
 * ingredient this release lacks, or a diet it dropped. A diet the shopper didn't change keeps its
 * saved record, so a preset or setting this release lacks isn't replaced by the fallback
 * `readPreferences` shows meanwhile. A release that drops something and a later one that brings
 * it back then never lose the shopper's choice.
 */
export function preferencesToSave(
  next: Preferences,
  saved: unknown,
  kb: KnowledgeBase,
): Preferences {
  if (!isObject(saved) || saved.version !== 1) return next;
  const knownDiets = new Set(kb.diets.map((d) => d.id));
  const knownIngredients = new Set(kb.ingredients.map((i) => i.id));
  const savedDiets = isObject(saved.diets) ? saved.diets : {};
  const shown = readPreferences(saved, kb);
  const diets: Record<string, DietPreference> = {};
  for (const [id, value] of Object.entries(savedDiets)) {
    if (!knownDiets.has(id)) diets[id] = value as DietPreference;
  }
  for (const [id, pref] of Object.entries(next.diets)) {
    const unchanged = shown.diets[id] !== undefined && sameDiet(pref, shown.diets[id]);
    diets[id] =
      unchanged && isObject(savedDiets[id]) ? (savedDiets[id] as unknown as DietPreference) : pref;
  }
  const otherOverrides: IngredientOverride[] = [];
  for (const o of Array.isArray(saved.overrides) ? saved.overrides : []) {
    if (!isObject(o) || typeof o.ingredient !== 'string' || knownIngredients.has(o.ingredient)) {
      continue;
    }
    if (o.override !== 'allow' && o.override !== 'avoid') continue;
    if (otherOverrides.some((p) => p.ingredient === o.ingredient)) continue;
    otherOverrides.push({ ingredient: o.ingredient, override: o.override });
  }
  return { ...next, diets, overrides: [...next.overrides, ...otherOverrides] };
}

function sameDiet(a: DietPreference, b: DietPreference): boolean {
  const settings = (p: DietPreference) => JSON.stringify(Object.entries(p.settings).sort());
  return a.enabled === b.enabled && a.preset === b.preset && settings(a) === settings(b);
}

// --- Changes. Each returns new preferences and leaves the old ones as they were. ---

export function setDietEnabled(prefs: Preferences, dietId: string, enabled: boolean): Preferences {
  return updateDiet(prefs, dietId, (d) => ({ ...d, enabled }));
}

/** Picks a preset, which resets the diet's settings to that preset's defaults. */
export function choosePreset(
  prefs: Preferences,
  kb: KnowledgeBase,
  dietId: string,
  preset: string,
): Preferences {
  const diet = findDiet(kb, dietId);
  if (!diet.presets.includes(preset)) throw new Error(`Unknown preset "${preset}" for ${dietId}`);
  return updateDiet(prefs, dietId, (d) => ({ ...d, preset, settings: {} }));
}

/**
 * Turns one setting on or off. When the diet's settings then match a preset exactly, that preset
 * is chosen, as the mockup does when every Strict setting is switched on by hand.
 */
export function setSetting(
  prefs: Preferences,
  kb: KnowledgeBase,
  dietId: string,
  settingId: string,
  value: boolean,
): Preferences {
  const diet = findDiet(kb, dietId);
  if (!diet.settings.some((s) => s.id === settingId)) {
    throw new Error(`Unknown setting "${settingId}" for ${dietId}`);
  }
  return updateDiet(prefs, dietId, (d) => {
    const values = { ...settingValues(diet, d), [settingId]: value };
    return { ...d, ...fromValues(diet, d.preset, values) };
  });
}

/** Adds an override, or changes the one the ingredient already has. */
export function setOverride(
  prefs: Preferences,
  ingredient: string,
  override: Override,
): Preferences {
  const existing = prefs.overrides.some((o) => o.ingredient === ingredient);
  return {
    ...prefs,
    overrides: existing
      ? prefs.overrides.map((o) => (o.ingredient === ingredient ? { ingredient, override } : o))
      : [...prefs.overrides, { ingredient, override }],
  };
}

export function removeOverride(prefs: Preferences, ingredient: string): Preferences {
  return { ...prefs, overrides: prefs.overrides.filter((o) => o.ingredient !== ingredient) };
}

export function setTreatCantConfirmAsNo(prefs: Preferences, value: boolean): Preferences {
  return { ...prefs, treatCantConfirmAsNo: value };
}

/** Ends the first-run screen. Needs at least one diet checked. */
export function finishOnboarding(prefs: Preferences, kb: KnowledgeBase): Preferences {
  if (enabledDiets(prefs, kb).length === 0) throw new Error('Pick at least one diet first');
  return { ...prefs, onboarded: true };
}

// --- Reading them ---

/** The checked diets, in the ingredient database's order. */
export function enabledDiets(prefs: Preferences, kb: KnowledgeBase): Diet[] {
  return kb.diets.filter((d) => prefs.diets[d.id]?.enabled);
}

/** What the rules engine needs for each checked diet. */
export function dietChoices(prefs: Preferences, kb: KnowledgeBase): DietChoice[] {
  const ingredients = Object.fromEntries(prefs.overrides.map((o) => [o.ingredient, o.override]));
  return enabledDiets(prefs, kb).map((diet) => {
    const d = prefs.diets[diet.id]!;
    return { diet: diet.id, preset: d.preset, settings: d.settings, ingredients };
  });
}

/** Every setting's value for the diet, after the shopper's changes. */
export function settingValues(diet: Diet, pref: DietPreference): Record<string, boolean> {
  return { ...presetValues(diet, pref.preset), ...pref.settings };
}

/** Whether the shopper changed a setting from the preset's defaults. */
export function isCustom(pref: DietPreference): boolean {
  return Object.keys(pref.settings).length > 0;
}

/** "Standard" for the preset `standard`. */
export function presetLabel(preset: string): string {
  return preset.charAt(0).toUpperCase() + preset.slice(1);
}

/**
 * The diet as the app names it: "Vegetarian", or with the preset when the diet has more than one,
 * "Jain · Standard", or "Jain · Custom" once a setting differs from both presets.
 */
export function dietName(diet: Diet, pref: DietPreference): string {
  if (diet.presets.length < 2) return diet.label;
  return `${diet.label} · ${isCustom(pref) ? 'Custom' : presetLabel(pref.preset)}`;
}

/**
 * What the diet always excludes, in the ingredient database's own category names, for "Always
 * avoided: ..." on the diet's card. Category names can contain commas, so they're joined with
 * semicolons.
 */
export function alwaysAvoided(diet: Diet, kb: KnowledgeBase): string {
  const names = diet.excluded.map((id) => {
    const label = kb.categories.find((c) => c.id === id)?.label ?? id;
    return label.charAt(0).toLowerCase() + label.slice(1);
  });
  if (names.length < 3) return names.join(' and ');
  return `${names.slice(0, -1).join('; ')}; and ${names.at(-1)}`;
}

// --- Helpers ---

function findDiet(kb: KnowledgeBase, dietId: string): Diet {
  const diet = kb.diets.find((d) => d.id === dietId);
  if (!diet) throw new Error(`Unknown diet "${dietId}"`);
  return diet;
}

function updateDiet(
  prefs: Preferences,
  dietId: string,
  change: (d: DietPreference) => DietPreference,
): Preferences {
  const current = prefs.diets[dietId];
  if (!current) throw new Error(`Unknown diet "${dietId}"`);
  return { ...prefs, diets: { ...prefs.diets, [dietId]: change(current) } };
}

function presetValues(diet: Diet, preset: string): Record<string, boolean> {
  return Object.fromEntries(diet.settings.map((s) => [s.id, s.defaults[preset] ?? false]));
}

/**
 * Stores full setting values as a preset plus changes. A preset that matches exactly wins, the
 * current one first, so the changes stay empty.
 */
function fromValues(
  diet: Diet,
  preset: string,
  values: Record<string, boolean>,
): Pick<DietPreference, 'preset' | 'settings'> {
  const candidates = [preset, ...diet.presets.filter((p) => p !== preset)];
  const exact = candidates.find((p) =>
    diet.settings.every((s) => values[s.id] === (s.defaults[p] ?? false)),
  );
  if (exact) return { preset: exact, settings: {} };
  const base = presetValues(diet, preset);
  const settings: Record<string, boolean> = {};
  for (const s of diet.settings) {
    if (values[s.id] !== base[s.id]) settings[s.id] = values[s.id]!;
  }
  return { preset, settings };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
