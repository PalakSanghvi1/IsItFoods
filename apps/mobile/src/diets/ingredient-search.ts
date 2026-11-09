/**
 * Finds the ingredient database entry for what the shopper types when adding an override. Plain
 * TypeScript with no React Native imports, so the tests run it in Node.
 *
 * Spellings are compared the way the label matcher compares them, so "E330", "Citric Acid" and
 * "citric acids" all find the same entry.
 */
import { phraseKey, type Ingredient, type KnowledgeBase } from '@isitfoods/engine';

export interface Suggestion {
  ingredient: Ingredient;
  /**
   * The label spelling that matched, when the entry's name doesn't start with it: "citric acid"
   * for "Fermentation-made additives", but nothing for "lecithin" in "Lecithin (source not stated)".
   */
  spelling?: string;
}

export interface IngredientSearch {
  /** The entry whose name or one of whose label spellings is exactly what was typed. */
  match?: Suggestion;
  /** Without an exact match, entries with a word that starts with what was typed, best first. */
  suggestions: Suggestion[];
}

interface Spelling {
  ingredient: Ingredient;
  key: string;
  text: string;
  isName: boolean;
  nameKey: string;
}

const indexes = new WeakMap<KnowledgeBase, Spelling[]>();

export function searchIngredients(query: string, kb: KnowledgeBase, limit = 4): IngredientSearch {
  const key = phraseKey(query);
  if (key === '') return { suggestions: [] };
  const spellings = index(kb);

  const exact = spellings.find((s) => s.key === key);
  if (exact) return { match: suggestion(exact), suggestions: [] };

  // Best spelling per entry: names before other spellings, a match at the start before one later.
  const best = new Map<string, { spelling: Spelling; rank: number }>();
  for (const s of spellings) {
    const position = s.key.startsWith(key) ? 0 : ` ${s.key}`.includes(` ${key}`) ? 1 : -1;
    if (position < 0) continue;
    const rank = position * 2 + (s.isName ? 0 : 1);
    const current = best.get(s.ingredient.id);
    if (!current || rank < current.rank) best.set(s.ingredient.id, { spelling: s, rank });
  }
  const suggestions = [...best.values()]
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        a.spelling.text.length - b.spelling.text.length ||
        a.spelling.ingredient.name.localeCompare(b.spelling.ingredient.name),
    )
    .slice(0, limit)
    .map((b) => suggestion(b.spelling));
  return { suggestions };
}

function suggestion(s: Spelling): Suggestion {
  return s.nameKey.startsWith(s.key)
    ? { ingredient: s.ingredient }
    : { ingredient: s.ingredient, spelling: s.text };
}

function index(kb: KnowledgeBase): Spelling[] {
  let spellings = indexes.get(kb);
  if (!spellings) {
    spellings = kb.ingredients.flatMap((ingredient) => {
      const nameKey = phraseKey(ingredient.name);
      return [
        { ingredient, key: nameKey, text: ingredient.name, isName: true, nameKey },
        ...ingredient.aliases.map((text) => ({
          ingredient,
          key: phraseKey(text),
          text,
          isName: false,
          nameKey,
        })),
      ];
    });
    indexes.set(kb, spellings);
  }
  return spellings;
}
