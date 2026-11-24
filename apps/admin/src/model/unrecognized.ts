/**
 * Ingredients our database doesn't have, from the lists the owner can see: label photos shoppers
 * sent, and the products they sent suggestions about. The engine reads each list, as on the phone,
 * and a product with one of these is Incomplete. Plain and tested.
 */
import {
  matchLabel,
  parseLabel,
  phraseKey,
  type KnowledgeBase,
  type MatchedIngredient,
} from '@isitfoods/engine';
import type { ListRow, ProductNames } from '../api/types.ts';

export interface UnknownIngredient {
  /** The words as the matcher compares them. */
  key: string;
  /** As first printed. */
  name: string;
  /**
   * `whole`: nothing in it is in the database. `part`: part of it is ("smoked zorblin salt"), and
   * these are the words left over.
   */
  kind: 'whole' | 'part';
  /** The lists it's on, newest first. */
  foundIn: {
    from: ListRow['from'];
    barcode: string;
    product: ProductNames;
    date: string;
    /** The whole ingredient as printed. */
    printed: string;
    text: string;
  }[];
}

/** Those on the most products first. */
export function unknownIngredients(
  lists: readonly ListRow[],
  kb: KnowledgeBase,
): UnknownIngredient[] {
  const found = new Map<string, UnknownIngredient>();
  for (const { from, barcode, product, text, date } of lists) {
    const note = (name: string, kind: UnknownIngredient['kind'], printed: string) => {
      const key = phraseKey(name);
      if (key === '') return;
      const entry = found.get(key) ?? { key, name, kind, foundIn: [] };
      found.set(key, entry);
      // Once for each list, however often it's printed there.
      if (!entry.foundIn.some((f) => f.barcode === barcode && f.text === text)) {
        entry.foundIn.push({ from, barcode, product, date, printed, text });
      }
    };
    for (const item of matchLabel(parseLabel(text), kb).ingredients) walk(item, note);
  }
  for (const entry of found.values()) {
    entry.foundIn.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  }
  return [...found.values()].sort(
    (a, b) => productsWith(b) - productsWith(a) || (a.key < b.key ? -1 : 1),
  );
}

export function productsWith({ foundIn }: UnknownIngredient): number {
  return new Set(foundIn.map((f) => f.barcode)).size;
}

function walk(
  node: MatchedIngredient,
  note: (name: string, kind: UnknownIngredient['kind'], printed: string) => void,
) {
  if (node.status === 'partial') {
    for (const words of node.unrecognized) note(words, 'part', node.text);
  } else if (node.status === 'unknown' && node.children.length === 0) {
    // With sub-ingredients, those say what it is.
    note(node.text, 'whole', node.text);
  }
  for (const child of node.children) walk(child, note);
}
