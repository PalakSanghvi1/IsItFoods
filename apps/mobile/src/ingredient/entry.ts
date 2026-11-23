/**
 * One ingredient database entry on its own, outside any product: what each of the shopper's diets
 * makes of it. The rules engine decides, exactly as it would for a one-ingredient label (CLAUDE.md,
 * rule 1). Plain TypeScript with no React Native imports, so the tests run it in Node.
 */
import {
  matchLabel,
  parseLabel,
  type Ingredient,
  type IngredientMatch,
  type KnowledgeBase,
  type MatchedLabel,
} from '@isitfoods/engine';

import type { Preferences } from '../diets/preferences';
import { entryInProduct, type EntryInDiet } from '../result/explain';
import { judgeMatched } from '../scan/product';

/**
 * Words in what the shopper typed that narrow where the ingredient comes from, as they would on a
 * label: "soy" in "soy lecithin" rules out egg lecithin.
 */
export interface Narrowing {
  /** What the shopper typed. */
  phrase: string;
  /** Each narrowing qualifier: the words as typed, and what they say, from the database. */
  qualifiers: { text: string; labels: string[] }[];
  /** Category labels for what it always contains, as typed. */
  alwaysContains: string[];
  /** Category labels for where it can still come from, as typed. */
  mayComeFrom: string[];
  /** Category labels for the sources the qualifiers ruled out. */
  ruledOut: string[];
}

export interface EntryAcrossDiets {
  diets: EntryInDiet[];
  /** Set when the verdicts are for what was typed, narrowed by its qualifiers. */
  narrowing?: Narrowing;
}

/**
 * How the entry fares for each of the shopper's checked diets, with their settings and overrides.
 * With a phrase that reads as just this entry with a narrowing qualifier ("soy lecithin"), the
 * verdicts are for the phrase as typed; otherwise for the entry as the database describes it.
 */
export function entryAcrossDiets(
  entryId: string,
  prefs: Preferences,
  kb: KnowledgeBase,
  phrase?: string,
): EntryAcrossDiets {
  const entry = kb.ingredients.find((i) => i.id === entryId);
  if (!entry) return { diets: [] };

  const reading = phrase === undefined ? undefined : readNarrowed(phrase, entryId, kb);
  const label = reading?.label ?? entryLabel(entry);
  const diets = entryInProduct(entry.id, judgeMatched(label, prefs, kb), kb);
  return reading ? { diets, narrowing: reading.narrowing } : { diets };
}

/**
 * What the shopper typed, read as a label, when it's exactly one fully recognized ingredient and
 * nothing else: no other ingredients, unknown words, options, sub-ingredients, statements or
 * bracket problems, any of which would change what the verdict is about.
 */
export function readAlone(
  phrase: string,
  kb: KnowledgeBase,
): { label: MatchedLabel; match: IngredientMatch } | undefined {
  const label = matchLabel(parseLabel(phrase), kb);
  if (
    label.structureProblems.length > 0 ||
    label.warnings.length > 0 ||
    label.contains.length > 0 ||
    label.mayContain.length > 0 ||
    label.notes.length > 0 ||
    label.ingredients.length !== 1
  ) {
    return undefined;
  }
  const node = label.ingredients[0]!;
  const match = node.matches[0];
  if (
    node.status !== 'matched' ||
    node.matches.length !== 1 ||
    match === undefined ||
    node.warnings.length > 0 ||
    node.childrenAreAlternatives ||
    node.optionsInName === true ||
    node.section === true ||
    // "Lecithin (soy)" is fine: the parenthetical only describes it.
    node.children.some((c) => c.status !== 'qualifier')
  ) {
    return undefined;
  }
  return { label, match };
}

/** The phrase's reading, when it's this entry alone and a qualifier in it narrowed it. */
export function readNarrowed(
  phrase: string,
  entryId: string,
  kb: KnowledgeBase,
): { label: MatchedLabel; narrowing: Narrowing } | undefined {
  const reading = readAlone(phrase, kb);
  if (!reading || reading.match.ingredientId !== entryId) return undefined;
  const narrowed = reading.match.qualifiers.filter((q) => q.narrowed);
  if (narrowed.length === 0) return undefined;

  const entry = kb.ingredients.find((i) => i.id === entryId)!;
  const categories = new Map(kb.categories.map((c) => [c.id, c.label]));
  const qualifiers = new Map(kb.qualifiers.map((q) => [q.id, q.label]));
  const label = (id: string) => categories.get(id) ?? id;
  const before = [...(entry.alwaysContains ?? []), ...(entry.mayComeFrom ?? [])];
  const after = new Set([...reading.match.alwaysContains, ...reading.match.mayComeFrom]);
  return {
    label: reading.label,
    narrowing: {
      phrase: phrase.trim(),
      qualifiers: narrowed.map((q) => ({
        text: q.text,
        labels: [...new Set(q.ids.map((id) => qualifiers.get(id) ?? id))],
      })),
      alwaysContains: reading.match.alwaysContains.map(label),
      mayComeFrom: reading.match.mayComeFrom.map(label),
      ruledOut: before.filter((c) => !after.has(c)).map(label),
    },
  };
}

/** A label holding just this entry, as the database describes it, with nothing around it. */
export function entryLabel(entry: Ingredient): MatchedLabel {
  return oneIngredient({
    ingredientId: entry.id,
    alias: entry.name,
    text: entry.name,
    alwaysContains: entry.alwaysContains ?? [],
    mayComeFrom: entry.mayComeFrom ?? [],
    qualifiers: [],
  });
}

/** A label holding just this match, as the matcher would read a spelling with nothing around it. */
function oneIngredient(match: IngredientMatch): MatchedLabel {
  return {
    ...parseLabel(''),
    ingredients: [
      {
        text: match.text,
        status: 'matched',
        matches: [match],
        unrecognized: [],
        warnings: [],
        children: [],
        childrenAreAlternatives: false,
      },
    ],
  };
}
