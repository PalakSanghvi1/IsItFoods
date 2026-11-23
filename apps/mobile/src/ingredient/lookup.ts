/**
 * The ingredient lookup: finds the ingredient database entries for whatever the shopper types,
 * the way a label is read. Plain TypeScript with no React Native imports, so the tests run it in
 * Node.
 *
 * Spellings are compared with the matcher's own normalization, so "Mono- & Diglycerides", "E471"
 * and "mono and diglycerides" all find the same entry. Text that isn't one spelling goes through
 * the matcher itself, so "soy lecithin" finds lecithin, narrowed by "soy", as on a label.
 */
import {
  matchLabel,
  parseLabel,
  phraseKey,
  type Ingredient,
  type KnowledgeBase,
  type MatchedIngredient,
} from '@isitfoods/engine';

import { findIngredient, suggestIngredients } from '../diets/ingredient-search';
import { readAlone, readNarrowed, type Narrowing } from './entry';

export interface LookupRow {
  ingredient: Ingredient;
  /**
   * The label spelling that found it, when the entry's name doesn't start with it: "citric acid"
   * for "Fermentation-made additives".
   */
  spelling?: string;
  /**
   * Set when what was typed is this entry alone, narrowed by a qualifier ("soy lecithin"). The
   * entry's screen then judges the phrase as typed.
   */
  narrowing?: Narrowing;
  /** What the matcher noted, like "vegan" in "vegan butter", which contradicts butter. */
  warnings: string[];
}

export interface Lookup {
  /** Best first, one per entry. */
  rows: LookupRow[];
  /** Words the matcher didn't recognize, when what was typed isn't one spelling. */
  unrecognized: string[];
  /**
   * What was typed reads as a list: several ingredients, options, or statements and brackets that
   * matter to a whole label ("salt, sugar", "salt ("). Each entry is still judged on its own, so
   * the screen says so, and offers checking the text as a list.
   */
  asList: boolean;
}

export function lookUpIngredients(query: string, kb: KnowledgeBase, limit = 8): Lookup {
  if (phraseKey(query) === '') return { rows: [], unrecognized: [], asList: false };
  const rows: LookupRow[] = [];
  const add = (row: LookupRow) => {
    if (!rows.some((r) => r.ingredient.id === row.ingredient.id)) rows.push(row);
  };
  let unknownWords: string[] = [];
  let asList = false;

  const exact = findIngredient(query, kb);
  if (exact) {
    // A qualifier can sit inside a spelling ("corn" in "modified corn starch"), so the matcher
    // still gets the last word on what it says.
    const narrowing = readNarrowed(query, exact.ingredient.id, kb)?.narrowing;
    add({ ...exact, ...(narrowing && { narrowing }), warnings: [] });
  } else {
    const reading = readAlone(query, kb);
    if (reading) {
      const ingredient = kb.ingredients.find((i) => i.id === reading.match.ingredientId)!;
      const narrowing = readNarrowed(query, ingredient.id, kb)?.narrowing;
      add({
        ingredient,
        ...spellingFor(ingredient, reading.match.alias),
        ...(narrowing && { narrowing }),
        warnings: [],
      });
    } else {
      // Several ingredients, or words the database doesn't know: every entry the matcher found,
      // each on its own terms.
      const label = matchLabel(parseLabel(query), kb);
      const nodes = label.ingredients.flatMap(flatten);
      asList =
        nodes.length > 1 ||
        label.structureProblems.length > 0 ||
        label.contains.length > 0 ||
        label.mayContain.length > 0 ||
        label.notes.length > 0;
      for (const node of nodes) {
        for (const m of node.matches) {
          const ingredient = kb.ingredients.find((i) => i.id === m.ingredientId);
          if (ingredient) add({ ingredient, ...spellingFor(ingredient, m.alias), warnings: [] });
        }
      }
      for (const node of nodes) {
        for (const warning of node.warnings) {
          const row = rows.find((r) =>
            node.matches.some((m) => m.ingredientId === r.ingredient.id),
          );
          row?.warnings.push(warning);
        }
      }
      unknownWords = [
        ...new Set(
          nodes.flatMap((n) =>
            n.status === 'unknown' || n.status === 'partial'
              ? n.unrecognized.length > 0
                ? n.unrecognized
                : [n.text]
              : [],
          ),
        ),
      ];
    }
  }

  const found = rows.length;
  let suggestions = suggestIngredients(query, kb, limit);
  // "soy lec": the last word isn't known yet, and nothing starts with the whole text, so suggest
  // for the word being typed.
  const words = query.trim().split(/\s+/);
  if (suggestions.length === 0 && unknownWords.length > 0 && words.length > 1) {
    suggestions = suggestIngredients(words.at(-1)!, kb, limit);
  }
  for (const s of suggestions) add({ ...s, warnings: [] });

  return {
    rows: rows.slice(0, limit),
    // Only once the matcher found something and nothing is left to suggest: "mystery" in "whey
    // mystery", but not a word still being typed, or text that's simply not an ingredient.
    unrecognized: found > 0 && suggestions.length === 0 ? unknownWords : [],
    asList: asList && found > 0,
  };
}

/** Every ingredient in a node, its sub-ingredients included, without parentheticals like "(soy)". */
function flatten(node: MatchedIngredient): MatchedIngredient[] {
  if (node.status === 'qualifier') return [];
  return [node, ...node.children.flatMap(flatten)];
}

function spellingFor(ingredient: Ingredient, alias: string): { spelling?: string } {
  return phraseKey(ingredient.name).startsWith(phraseKey(alias)) ? {} : { spelling: alias };
}
