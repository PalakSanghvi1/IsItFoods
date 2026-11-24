import type { Category, Ingredient, KnowledgeBase } from './types.ts';

/** One answer to "Where does this ingredient come from?", for one of its "may come from" categories. */
export interface SourceAnswer {
  category: string;
  /** In a shopper's words, from the ingredient database: "Plants, but not roots, bulbs or sprouts". */
  text: string;
  /** What it rules out about how it's made, or null: "With no alcohol or fermentation". */
  detail: string | null;
}

/**
 * The places an ingredient can come from, as a shopper would answer. A broad answer leaves out the
 * narrower ones offered beside it, so that loose evidence ("plant-based") doesn't pass for a
 * category it doesn't establish: `plant` means no other category, and onion is a plant too. For an
 * ingredient that can hold several at once, like a sauce, an answer says "Only": a rule with that
 * one category says nothing else is in it, and "it has butter" doesn't.
 *
 * Falls back to the category's label where a release has no words for shoppers.
 */
export function sourceAnswers(entry: Ingredient, kb: KnowledgeBase): SourceAnswer[] {
  const categories = new Map(kb.categories.map((c) => [c.id, c]));
  const offered = entry.mayComeFrom ?? [];
  const several = entry.mixture === true || entry.composite === true;
  return offered.map((id) => {
    const own = entry.sourceAnswers?.[id];
    if (own !== undefined) return { category: id, text: own, detail: null };
    const category = categories.get(id);
    if (category?.asSource === undefined) {
      return { category: id, text: category?.label ?? id, detail: null };
    }
    const beside = offered.flatMap((other) => categories.get(other) ?? []);
    const not = exceptions(beside, (c) => c.notIn?.[id]);
    const without = exceptions(beside, (c) => c.without?.[id]);
    const words = several ? `Only ${lowerFirst(category.asSource)}` : category.asSource;
    return {
      category: id,
      text: not.length > 0 ? `${words}, but not ${joinOr(not)}` : words,
      detail: without.length > 0 ? `With no ${joinOr(without)}` : null,
    };
  });
}

function exceptions(
  categories: readonly Category[],
  read: (category: Category) => readonly string[] | undefined,
): string[] {
  return [...new Set(categories.flatMap((c) => read(c) ?? []))];
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

function joinOr(words: readonly string[]): string {
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} or ${words.at(-1)}`;
}
