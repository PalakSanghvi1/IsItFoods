import type { Category, Ingredient, KnowledgeBase } from './types.ts';

/** From this many places on, a mixture gets the short answers. */
const SHORT_FROM = 7;

/** One answer to "Where does this ingredient come from?", for one of its "may come from" categories. */
export interface SourceAnswer {
  category: string;
  /** In a shopper's words, from the ingredient database: "Plants, but not roots, bulbs or sprouts". */
  text: string;
  /** What it rules out, on a line under it, or null: "With no alcohol or fermentation". */
  detail: string | null;
}

/**
 * The places an ingredient can come from, as a shopper would answer. A broad answer leaves out the
 * narrower ones offered beside it, so that loose evidence ("plant-based") doesn't pass for a
 * category it doesn't establish: `plant` means no other category, and onion is a plant too. For an
 * ingredient that can hold several at once, like a sauce, an answer says "Only": a rule with that
 * one category says nothing else is in it, and "it has butter" doesn't. A mixture of many places
 * only gets the answers someone could know (shortAnswers).
 *
 * Falls back to the category's label where a release has no words for shoppers.
 */
export function sourceAnswers(entry: Ingredient, kb: KnowledgeBase): SourceAnswer[] {
  const categories = new Map(kb.categories.map((c) => [c.id, c]));
  const offered = entry.mayComeFrom ?? [];
  const several = entry.mixture === true || entry.composite === true;
  if (several && offered.length >= SHORT_FROM && entry.sourceAnswers === undefined) {
    const short = shortAnswers(offered, categories, kb);
    if (short.length > 0) return short;
  }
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

/** Whether an answer says an ingredient has it, whatever else is in it: "It has meat in it". */
export function answerMeansContained(entry: Ingredient, category: string, kb: KnowledgeBase) {
  const words = kb.categories.find((c) => c.id === category)?.asContained;
  return (
    words !== undefined &&
    sourceAnswers(entry, kb).some((a) => a.category === category && a.text === words)
  );
}

/**
 * A mixture's answers when it could hold many things, like natural flavors: that it's only plants,
 * with all that leaves out on the line under it, or that it has something every diet always
 * excludes, which settles it whatever else is in it. "Only butter" is never all that's in a sauce,
 * so the rest goes in the note. Empty for a release without the words.
 */
function shortAnswers(
  offered: readonly string[],
  categories: ReadonlyMap<string, Category>,
  kb: KnowledgeBase,
): SourceAnswer[] {
  const beside = offered.flatMap((other) => categories.get(other) ?? []);
  return beside.flatMap((c): SourceAnswer[] => {
    if (c.wholeMixture === true && c.asSource !== undefined) {
      const not = exceptions(beside, (o) => [
        ...(o.notIn?.[c.id] ?? []),
        ...(o.without?.[c.id] ?? []),
      ]);
      const detail = not.length > 0 ? `No ${joinOr(not)}` : null;
      return [{ category: c.id, text: `Only ${lowerFirst(c.asSource)}`, detail }];
    }
    if (c.asContained !== undefined && kb.diets.every((d) => d.excluded.includes(c.id))) {
      return [{ category: c.id, text: c.asContained, detail: null }];
    }
    return [];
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
