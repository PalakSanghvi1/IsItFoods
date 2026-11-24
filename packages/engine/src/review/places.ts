/**
 * The places on a product's ingredient list that a rule can reach (build plan step 5.3). The
 * pre-check of a shopper's suggestion offers the open ones to Claude, which can only point at
 * them: which places there are, and where each ingredient can come from, is the engine's to say.
 */
import { judgeLabel, type IngredientVerdict } from '../judge/judge-label.ts';
import type { KnowledgeBase } from '../knowledge-base/types.ts';
import type { MatchedLabel } from '../matcher/match-label.ts';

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
  /** Which printed item it is, and which ones it's inside: two can have the same name. */
  item: number;
  itemsAround: number[];
  /** Where the database says it may come from. */
  mayComeFrom: string[];
  /** It can hold several of those at once, like a sauce: one of them in it isn't all of it. */
  several: boolean;
  /** Each of its parts can be from anywhere, like a sauce's. A cheese's sources are its rennet's. */
  mixture: boolean;
  /** What the label's own words leave of that: just plants for "soy lecithin". */
  labelSources: string[];
  /**
   * A food whose own list settles it, for every diet, as the judge says: "cheese (milk, cultures,
   * salt, enzymes)" is its enzymes' question.
   */
  settledByList: boolean;
}

/** Every place on the list with sources a rule could settle. */
export function labelPlaces(label: MatchedLabel, kb: KnowledgeBase): LabelPlace[] {
  const entries = new Map(kb.ingredients.map((i) => [i.id, i]));
  const places: LabelPlace[] = [];
  let items = 0;

  /** The same ingredients as each diet preset's judgement has them. */
  const walk = (
    judged: IngredientVerdict[][],
    inside: string[],
    around: string[],
    itemsAround: number[],
  ) => {
    judged[0]?.forEach((node, i) => {
      const item = ++items;
      const same = judged.map((ingredients) => ingredients[i]!);
      const path = [...around, node.text];
      const settledByList = same.every((n) => n.basis === 'sub_ingredients');
      // The options in "lard and/or soybean oil" are its children, each a place of its own.
      for (const match of node.basis === 'options' ? [] : node.matches) {
        const entry = entries.get(match.ingredientId);
        const mayComeFrom = entry?.mayComeFrom ?? [];
        if (mayComeFrom.length === 0) continue;
        places.push({
          number: places.length + 1,
          ingredient: match.ingredientId,
          path,
          inside,
          item,
          itemsAround,
          mayComeFrom: [...mayComeFrom],
          several: entry?.mixture === true || entry?.composite === true,
          mixture: entry?.mixture === true,
          labelSources: [...match.mayComeFrom, ...match.ruledOut],
          settledByList: settledByList && entry?.composite === true,
        });
      }
      walk(
        same.map((n) => n.children),
        [...inside, ...node.matches.map((m) => m.ingredientId)],
        path,
        [...itemsAround, item],
      );
    });
  };
  const choices = kb.diets.flatMap((d) => d.presets.map((preset) => ({ diet: d.id, preset })));
  walk(
    choices.map((choice) => judgeLabel(label, choice, undefined, kb).ingredients),
    [],
    [],
    [],
  );
  return places;
}

/**
 * The places evidence can settle: all but the foods their own lists settle, unless the claim is
 * about one.
 */
export function openPlaces(places: readonly LabelPlace[], claimed: string | null): LabelPlace[] {
  return places.filter((p) => !p.settledByList || p.ingredient === claimed);
}

/** A place as a check records it, to tell later whether its number still means the same one. */
export type PlaceRef = Pick<LabelPlace, 'number' | 'ingredient' | 'path'>;

export function placeRefs(places: readonly LabelPlace[]): PlaceRef[] {
  return places.map(({ number, ingredient, path }) => ({ number, ingredient, path }));
}

/**
 * Whether a stored reading of some evidence can be checked again today. Its facts point at places by
 * number, and a changed list or ingredient database can give a number to another ingredient, or to
 * the same one printed somewhere else. So it has to be the same list, with the same places to point
 * at (`open`, as the check offered them). A check that didn't record its places (before version 3)
 * only counts for the same release too.
 */
export function readingFits(
  check: {
    reading: { facts: readonly { place: number }[] } | null;
    places?: readonly PlaceRef[];
    checkedWith: { release: string; list: { fingerprint: string } };
  },
  open: readonly LabelPlace[],
  list: { fingerprint: string },
  release: string,
): boolean {
  if ((check.reading?.facts ?? []).length === 0) return true;
  if (check.checkedWith.list.fingerprint !== list.fingerprint) return false;
  if (!check.places) return check.checkedWith.release === release;
  return samePlaces(check.places, placeRefs(open));
}

function samePlaces(a: readonly PlaceRef[], b: readonly PlaceRef[]): boolean {
  return (
    a.length === b.length &&
    a.every((place, i) => {
      const other = b[i]!;
      return (
        place.number === other.number &&
        place.ingredient === other.ingredient &&
        place.path.join('\n') === other.path.join('\n')
      );
    })
  );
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
