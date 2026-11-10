/**
 * What the app shows about a looked-up product: its name, where its ingredients came from, and
 * each diet's verdict. Plain TypeScript with no React Native imports, so the tests run it in Node.
 */
import {
  judgeLabel,
  matchLabel,
  parseLabel,
  type Diet,
  type DietVerdict,
  type KnowledgeBase,
  type Verdict,
} from '@isitfoods/engine';

import { dietChoices, dietName, type Preferences } from '../diets/preferences';
import type { CheckLabelReason, IngredientSource, LookupIngredients } from './lookup';

export interface DietResult {
  dietId: string;
  /** The diet as the app names it, e.g. "Jain · Standard". */
  name: string;
  verdict: Verdict;
}

/** One checked diet's full verdict, with the reasons behind it. */
export interface DietJudgement {
  dietId: string;
  /** The diet as the app names it, e.g. "Jain · Standard". */
  name: string;
  diet: Diet;
  verdict: DietVerdict;
}

/**
 * Each checked diet's verdict for an ingredient list, with the shopper's settings and overrides.
 * Verified rules arrive with the downloaded ingredient database, which the app doesn't fetch yet.
 */
export function judgeProduct(text: string, prefs: Preferences, kb: KnowledgeBase): DietJudgement[] {
  const label = matchLabel(parseLabel(text), kb);
  return dietChoices(prefs, kb).map((choice) => {
    const diet = kb.diets.find((d) => d.id === choice.diet)!;
    return {
      dietId: diet.id,
      name: dietName(diet, prefs.diets[diet.id]!),
      diet,
      verdict: judgeLabel(label, choice, undefined, kb),
    };
  });
}

/** Just each checked diet's verdict, for chips. */
export function labelVerdicts(text: string, prefs: Preferences, kb: KnowledgeBase): DietResult[] {
  return judgeProduct(text, prefs, kb).map((j) => ({
    dietId: j.dietId,
    name: j.name,
    verdict: j.verdict.verdict,
  }));
}

/**
 * A product name as it should read. USDA lists most names in capitals ("SNACKING ROUND MUESLI
 * BUNS"), so a name with no lowercase letters is put in title case. Other names are left alone.
 */
export function displayName(text: string): string {
  const trimmed = text.trim().replace(/\s+/g, ' ');
  if (/[a-z]/.test(trimmed) || !/[A-Z]/.test(trimmed)) return trimmed;
  return trimmed
    .toLowerCase()
    .split(' ')
    .map((word) =>
      word.replace(/^([^a-z]*)([a-z])/, (_, lead: string, c: string) => lead + c.toUpperCase()),
    )
    .join(' ');
}

const SOURCE_NAMES: Record<IngredientSource, string> = {
  label_photo: 'a label photo',
  usda: 'USDA data',
  open_food_facts: 'Open Food Facts',
  manual: 'our own records',
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Ingredients from USDA data, May 2025". */
export function sourceLine(ingredients: LookupIngredients): string {
  const [year, month] = ingredients.sourceDate.split('-');
  const monthName = MONTHS[Number(month) - 1];
  const when = monthName && year ? `, ${monthName} ${year}` : '';
  return `Ingredients from ${SOURCE_NAMES[ingredients.source] ?? ingredients.source}${when}`;
}

/** Why the label is worth checking, in a line under the source: "From a database, not a label photo". */
export function checkLabelNote(reasons: CheckLabelReason[]): string | null {
  const parts: string[] = [];
  if (reasons.includes('database')) parts.push('From a database, not a label photo');
  if (reasons.includes('old')) parts.push('More than 6 months old');
  return parts.length > 0 ? parts.join(' · ') : null;
}
