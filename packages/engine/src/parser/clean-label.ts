/**
 * Separates an ingredient list from the rest of a package's text. Lists from databases, Open Food
 * Facts above all, sometimes carry text a photo of the back caught with them: the Nutrition Facts
 * panel, the maker's address, a website. Left in, that text reads as unrecognized ingredients, or
 * worse, hides where the list ends.
 *
 * - Package text before an "Ingredients:" heading is dropped.
 * - The list ends where package text starts: company text (an address, a website, "Distributed
 *   by") or a nutrition panel. A "Contains:" allergen statement after it is kept.
 * - A list cut short could hide an ingredient and give a wrong Yes, so a cut list is unusable when
 *   even one ingredient the database recognizes, even in part, comes after the package text: the
 *   list may carry on there, and one ingredient ("gelatin", "gelatin mystery") can decide a
 *   verdict. A nutrition panel can be read in columns and mixed into the list, so after one the
 *   list must also have ended before it, with a period or a closing bracket.
 * - A cut list with no ingredient the database recognizes, even in part, is unusable: what's left
 *   is package text too.
 * - A supplement's "Other ingredients:" after its facts panel is unusable, since the panel holds
 *   the main ingredients.
 */
import { matchLabel, type MatchedIngredient } from '../matcher/match-label';
import { parseLabel } from './parse-label';

export interface CleanedLabel {
  /** The list without package text. The input, with spacing tidied, when there was none. */
  text: string;
  /** Whether package text was removed. */
  changed: boolean;
  /** False when the list can't be separated from the package text reliably. */
  usable: boolean;
}

const NUTRITION =
  /nutrition\s+facts|supplement\s+facts|serving\s+size|servings\s+per\s+(?:container|package|pack|bag|box|bottle)|amount\s+per\s+serving|%\s*daily\s+values?|\bdaily\s+values?\b|total\s+fat\b|total\s+carb|saturated\s+fat\s*\d|trans\s+fat\s*\d|\bcalories\b\s*:?\s*\d|\bcalories\s+from\b|\b(?:sodium|protein|cholesterol|potassium|dietary\s+fiber|total\s+sugars?)\s*:?\s*\d+(?:\.\d+)?\s*(?:mg|mcg|g)\b/gi;
const COMPANY =
  // "©" on its own: in "JalapeÃ±o"-style misencoded text it's part of a word.
  /www\.|https?:\/\/|\.com\b|(?<!\p{L})©|\(c\)\s*\d{4}|\b(?:distributed|manufactured|packed|marketed|imported)\s+(?:by|for)\b|\bquestions\b|\b1[-.\s]?8\d\d[-.\s]\d{3}|\bkeep\s+refrigerated\b|\bbest\s+(?:by|before)\b|\bnet\s+(?:wt|weight)\b/giu;
// After a panel, the heading's colon is sometimes missing: "Ingredients Water, Sugar".
const HEADING = /\b(other\s+)?ingredients?\b\s*[:\-–—]?\s*/i;
/** What's left of a sentence that pointed to a removed website or phone number: "Visit". */
const DANGLING_POINTER = /\s*\b(?:visit|see|go\s+to|call|at)\s*$/i;
/**
 * Words a nutrition panel shares with ingredient lists ("sugars", "iron", "vitamin d"), and its
 * amounts, removed before looking for ingredients after a panel.
 */
const PANEL_WORDS =
  /\b(?:nutrition\s+facts|supplement\s+facts|serving\s+size|servings?\s+per\s+container|amount\s+per\s+serving|%\s*daily\s+values?|daily\s+values?|calories(?:\s+from\s+fat)?|(?:total|saturated|trans|poly-?unsaturated|mono-?unsaturated)\s+fat|fat|cholesterol|sodium|total\s+carbohydrates?|carbohydrates?|dietary\s+fiber|fiber|(?:total|added)\s+sugars?|includes|sugars?|sugar\s+alcohols?|protein|vitamin\s+[a-z]\d*|calcium|iron|potassium|magnesium|zinc|thiamine?|riboflavin|niacin|folate|less\s+than|kj|kcal)\b|\d+(?:\.\d+)?\s*(?:%|mg|mcg|g|kj|kcal|iu)?/gi;

export function cleanLabelText(raw: string): CleanedLabel {
  const original = raw.replace(/\s+/g, ' ').trim();
  let text = original;
  let usable = true;

  // Package text before an "Ingredients:" heading.
  const heading = HEADING.exec(text);
  if (heading && heading.index > 0) {
    const before = text.slice(0, heading.index);
    if (firstMarker(NUTRITION, before) >= 0 || firstMarker(COMPANY, before) >= 0) {
      if (heading[1] || /supplement\s+facts/i.test(before)) usable = false;
      text = text.slice(heading.index + heading[0].length).trim();
    }
  }

  // Package text after the list.
  const nutrition = firstMarker(NUTRITION, text);
  const company = firstMarker(COMPANY, text);
  const end = Math.min(...[nutrition, company].filter((i) => i >= 0));
  if (Number.isFinite(end)) {
    const list = text.slice(0, end).trim();
    const rest = text.slice(end);
    const afterCut = rest.replace(PANEL_WORDS, ' ').replace(COMPANY, ' ');
    if (recognizedIngredients(afterCut) >= 1) usable = false;
    if (end === nutrition && !/[.)\]]$/.test(list)) usable = false;
    text = list.replace(DANGLING_POINTER, '').replace(/[\s,;:\-–—]+$/, '');
    if (recognizedIngredients(text) === 0) usable = false;
    const contains = /\bcontains\s*:\s*([^.]{1,120})\./i.exec(rest);
    if (contains && !/\bcontains\s*:/i.test(text)) text += ` Contains: ${contains[1]!.trim()}.`;
  }

  if (text.length < 3 || !/\p{L}/u.test(text)) usable = false;
  return { text, changed: text !== original, usable };
}

/**
 * Where the first marker is, or -1. A marker in a footnote (a sentence starting with *, † or ‡,
 * such as "*Adds a trivial amount of total fat") doesn't count.
 */
function firstMarker(pattern: RegExp, text: string): number {
  pattern.lastIndex = 0;
  for (const match of text.matchAll(pattern)) {
    const sentenceStart = Math.max(text.lastIndexOf('. ', match.index), -1) + 1;
    if (!/^\s*[*†‡]/.test(text.slice(sentenceStart, match.index))) return match.index;
  }
  return -1;
}

/**
 * How many ingredients in the text the database recognizes, at least in part: "gelatin mystery"
 * and "gelatin (mystery)" each count, since the gelatin can decide a verdict.
 */
function recognizedIngredients(text: string): number {
  let count = 0;
  const walk = (items: MatchedIngredient[]) => {
    for (const item of items) {
      if (item.matches.length > 0) count++;
      walk(item.children);
    }
  };
  walk(matchLabel(parseLabel(text)).ingredients);
  return count;
}
