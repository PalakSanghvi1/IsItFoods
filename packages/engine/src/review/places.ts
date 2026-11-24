/**
 * The places on a product's ingredient list that a rule can settle (build plan step 5.3). The
 * pre-check of a shopper's suggestion offers these to Claude, which can only point at them: which
 * places there are, and where each ingredient can come from, is the engine's to say.
 */
import type { KnowledgeBase } from '../knowledge-base/types.ts';
import type { MatchedIngredient, MatchedLabel } from '../matcher/match-label.ts';

/** One time an ingredient is printed. The same ingredient in two cheeses is two places. */
export interface LabelPlace {
  /** Counts from 1, in the list's order. */
  number: number;
  /** The ingredient database entry. */
  ingredient: string;
  /** As printed, outermost first: ["cheese", "enzymes"]. */
  path: string[];
  /** The ingredient ids of everything it's printed inside, outermost first. */
  inside: string[];
  /** Where the database says it may come from. */
  mayComeFrom: string[];
  /** What the label's own words leave of that: just plants for "soy lecithin". */
  labelSources: string[];
}

/** Every place on the list with sources a rule could settle. */
export function labelPlaces(label: MatchedLabel, kb: KnowledgeBase): LabelPlace[] {
  const entries = new Map(kb.ingredients.map((i) => [i.id, i]));
  const places: LabelPlace[] = [];
  const walk = (node: MatchedIngredient, inside: string[], around: string[]) => {
    // A parenthetical that only describes its parent isn't an ingredient.
    if (node.status === 'qualifier') return;
    // A section header that names no ingredient ("Filling:") is part of the path all the same.
    const path = [...around, node.text];
    for (const match of node.matches) {
      const mayComeFrom = entries.get(match.ingredientId)?.mayComeFrom ?? [];
      if (mayComeFrom.length === 0) continue;
      places.push({
        number: places.length + 1,
        ingredient: match.ingredientId,
        path,
        inside,
        mayComeFrom: [...mayComeFrom],
        labelSources: [...match.mayComeFrom],
      });
    }
    const within = [...inside, ...node.matches.map((m) => m.ingredientId)];
    for (const child of node.children) walk(child, within, path);
  };
  for (const node of label.ingredients) walk(node, [], []);
  return places;
}

/** The places a rule for this ingredient, limited to `within`, reaches, as the judge applies it. */
export function placesReached(
  places: readonly LabelPlace[],
  ingredient: string,
  within: string | undefined,
): LabelPlace[] {
  return places.filter(
    (p) => p.ingredient === ingredient && (within === undefined || p.inside.includes(within)),
  );
}
