/**
 * Finds the ingredient list in the text the phone reads off a label photo, and checks how much of
 * it the ingredient database recognizes. Used by the label-reading test screen (build plan step
 * 4.5); step 4.6 crops to the list using where each line is. Plain TypeScript with no React Native
 * imports, so the tests run it in Node.
 */
import {
  matchLabel,
  parseLabel,
  type KnowledgeBase,
  type MatchedIngredient,
} from '@isitfoods/engine';

/** Lines after the list that start something else: the maker, the nutrition panel, storage. */
const AFTER_LIST =
  /^(distributed|manufactured|made by|made in|packed|produced|nutrition|serving|servings|amount per|calories|best (by|before)|use by|keep |store |refrigerate|questions|www\.|visit |©)/i;

/**
 * The ingredient list in a label's lines of text: from the "Ingredients" heading to the first line
 * that starts something else. Lines are joined with spaces, and a word broken with a hyphen at the
 * end of a line is joined back up. Null when there's no heading.
 */
export function ingredientSection(lines: string[]): string | null {
  const start = lines.findIndex((l) => /\bingredients?\b/i.test(l));
  if (start < 0) return null;
  const parts = [lines[start]!.replace(/^.*?\bingredients?\b\s*[:.\-–—]?\s*/i, '')];
  for (const line of lines.slice(start + 1)) {
    if (AFTER_LIST.test(line.trim())) break;
    parts.push(line);
  }
  let text = '';
  for (const raw of parts) {
    const line = raw.trim();
    if (line === '') continue;
    if (text.endsWith('-') && !/^(and|or|&)\b/i.test(line)) text = text.slice(0, -1) + line;
    else text = text === '' ? line : `${text} ${line}`;
  }
  return text === '' ? null : text;
}

export interface ListCheck {
  /** Ingredients in the list, counting sub-ingredients and not the names of composite foods. */
  ingredients: number;
  /** The ones the ingredient database doesn't recognize, as read. */
  unrecognized: string[];
}

/** How much of an ingredient list the database recognizes, as a quick measure of the read. */
export function checkList(list: string, kb: KnowledgeBase): ListCheck {
  const leaves = flatten(matchLabel(parseLabel(list), kb).ingredients).filter(
    (i) => i.children.length === 0 && !i.section,
  );
  return {
    ingredients: leaves.length,
    unrecognized: leaves
      .filter((i) => i.status === 'unknown' || i.status === 'partial')
      .map((i) => i.text),
  };
}

function flatten(items: MatchedIngredient[]): MatchedIngredient[] {
  return items.flatMap((i) => [i, ...flatten(i.children)]);
}
