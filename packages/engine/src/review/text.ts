/**
 * The pre-check's sentences (build plan step 5.3): fixed templates filled from the ingredient
 * database's own words. The only text from Claude is its reading of the evidence, which appears
 * as the evidence's words ("It names “Cheddar Crackers” only").
 */
import type { SaidSources } from '../judge/sources.ts';
import type { KnowledgeBase } from '../knowledge-base/types.ts';
import type { SourceRule } from '../rules/rules.ts';
import type { RelationKind } from './effects.ts';
import type { LabelPlace } from './places.ts';
import type {
  Covers,
  Included,
  PlacedFact,
  RequestedScope,
  ReviewContext,
  SourceKind,
  Support,
} from './review.ts';

/** The ingredient database's names, as sentences use them. */
export interface Names {
  /** An entry's name without its note: "Cheese (rennet not stated)" is "Cheese". */
  entry(id: string): string;
  /** The same inside a sentence: "cheese", but "Vitamin D3" is "vitamin D3". */
  inSentence(id: string): string;
  /** Category labels inside a sentence, joined: "meat, fish & slaughter by-products or eggs". */
  sources(ids: readonly string[]): string;
  /**
   * What a rule says about where an ingredient comes from, after "from": its sources as above, or
   * all of them, when the maker uses every one.
   */
  said(rule: SaidSources): string;
}

export function namesFrom(kb: KnowledgeBase): Names {
  const entries = new Map(kb.ingredients.map((i) => [i.id, i.name]));
  const labels = new Map(kb.categories.map((c) => [c.id, c.label]));
  const entry = (id: string) => (entries.get(id) ?? id).replace(/\s*\([^()]*\)$/, '');
  const words = (ids: readonly string[]) => ids.map((id) => lowerFirst(labels.get(id) ?? id));
  return {
    entry,
    inSentence: (id) => lowerFirst(entry(id)),
    sources: (ids) => joinOr(words(ids)),
    said: ({ comesFrom, usesAll }) =>
      usesAll
        ? `${joinAnd(words(comesFrom))} (the maker uses all of these and doesn’t say which)`
        : joinOr(words(comesFrom)),
  };
}

export const NO_EVIDENCE = 'No evidence was sent.';
export const LINK_NOT_READ = 'The link couldn’t be read. Open it yourself.';
export const LIST_CHANGED =
  'The product’s list has changed since this was sent, so no rule is drafted. Check it against the new list.';
export const LABEL_SETTLES = 'The label’s wording settles it on its own. No rule is needed.';
export const NO_CONFLICTS = 'No conflicting rules.';
export const SAFER =
  'It could make a verdict less strict. Open the evidence and confirm who it’s from before approving.';
export const STRICTER = 'It can only make verdicts stricter, so it gets a lighter review.';

/** What the evidence looks like. A screenshot can be forged, so it only ever "looks". */
export function evidence(kind: SourceKind, date: string, today: string): string {
  const dated =
    date === ''
      ? 'but shows no date'
      : date > today
        ? `but its date, ${dayMonthYear(date)}, is in the future`
        : `and is dated ${dayMonthYear(date)}`;
  switch (kind) {
    case 'maker_statement':
      return `The evidence looks like it’s from the maker, ${dated}.`;
    case 'certification':
      return `The evidence looks like a certification, ${dated}.`;
    case 'label':
      return 'The evidence is wording printed on the package.';
    case 'shopper_report':
      return 'This is only what the shopper wrote, with nothing from the maker to check it against.';
    case 'other':
      return 'The evidence isn’t from the maker, a certification or the package.';
    case 'none':
      return 'The evidence shows nothing about the product’s ingredients.';
  }
}

export function instructions(words: string): string {
  return `Part of it tells the reviewer or the AI what to do, so no rule is drafted. Read it yourself: “${words}”.`;
}

/** Claude may end a part with a period of its own. Dots that say it was cut off stay. */
export function unreadable(parts: readonly string[]): string {
  const words = parts.map((p) => p.replace(/([^.])\.$/, '$1')).join('; ');
  return `Couldn’t read: ${words}${/[.…]$/.test(words) ? '' : '.'}`;
}

/** How the evidence compares with the claim. */
export function claimLine(
  support: Support,
  claim: ReviewContext['claim'],
  covers: Covers,
  facts: readonly PlacedFact[],
  context: ReviewContext,
  names: Names,
): string {
  const { ingredient, comesFrom } = claim;
  if (covers === 'other_product') {
    return 'It isn’t about this product, so it doesn’t support the claim.';
  }
  if (covers === 'not_stated' && support === 'unclear') {
    return 'It doesn’t say it’s about this product, so whether it supports the claim can’t be told.';
  }
  if (ingredient === null || comesFrom === null) {
    switch (support) {
      case 'supported':
        return 'It bears out what the shopper wrote.';
      case 'contradicted':
        return 'It says something else than the shopper wrote.';
      case 'not_addressed':
        return 'It doesn’t say anything about what the shopper wrote.';
      default:
        return 'It’s unclear whether it bears out what the shopper wrote.';
    }
  }
  const name = names.inSentence(ingredient);
  const about = facts.filter((f) => f.place.ingredient === ingredient);
  const included = about.flatMap((f) => f.includes);
  const said = names.sources([
    ...new Set([...about.flatMap((f) => f.sources), ...included.flatMap((i) => i.sources)]),
  ]);
  const includedWords = (some: readonly Included[]) =>
    `${include(name)} ${joinAnd([...new Set(some.map((i) => names.sources(i.sources)))])}`;
  switch (support) {
    case 'supported':
      // A claim that it's in there is supported without words about all of it.
      return about.every((f) => f.sources.length === 1 && f.sources[0] === comesFrom)
        ? `It says what the claim says: the ${name} ${come(name)} from ${names.sources([comesFrom])}.`
        : `It says what the claim says: the ${name} ${include(name)} ${names.sources([comesFrom])}.`;
    case 'contradicted': {
      if (about.some((f) => f.ruledOut.includes(comesFrom))) {
        return `It rules out what the claim says: that the ${name} ${come(name)} from ${names.sources([comesFrom])}.`;
      }
      const others = included.filter((i) => i.sure && !i.sources.includes(comesFrom));
      if (others.length > 0) {
        return `It says the ${name} ${includedWords(others)}, not just ${names.sources([comesFrom])} as the claim says.`;
      }
      return `It says the ${name} ${come(name)} from ${said}, not ${names.sources([comesFrom])} as the claim says.`;
    }
    case 'word_only':
      return `Only the shopper’s own note says where the ${name} ${come(name)} from.`;
    case 'unclear':
      if (about.every((f) => f.otherSource === '')) {
        return `It says different things about where the ${name} ${come(name)} from, so whether it supports the claim can’t be told.`;
      }
      return `It gives a source for the ${name} that our database doesn’t list, so whether it supports the claim can’t be told.`;
    case 'partly': {
      const everywhere = context.places.filter((p) => p.ingredient === ingredient);
      const missing = everywhere.filter((p) => !about.some((f) => f.place.number === p.number));
      if (missing.length > 0) {
        return `It doesn’t cover every place the ${name} is on the list: nothing about ${joinAnd(missing.map(placeName))}.`;
      }
      const sure = included.filter((i) => i.sure);
      if (sure.length > 0) {
        return `It says the ${name} ${includedWords(sure)} but leaves the rest open, so it doesn’t fully support the claim.`;
      }
      return included.length > 0
        ? `It may be about only some of the ${name}, so it doesn’t fully support the claim.`
        : `It leaves more than one source open for the ${name}: ${said}.`;
    }
    default: {
      const others = [...new Set(facts.map((f) => whereIn(f.place, names)))];
      return others.length > 0
        ? `It covers ${joinAnd(others)}, not where the ${name} ${come(name)} from, so it doesn’t support the claim as written.`
        : `It doesn’t say where the ${name} ${come(name)} from, so it doesn’t support the claim.`;
    }
  }
}

export function otherSource(place: LabelPlace, words: string, names: Names): string {
  return `It gives a source for ${whereIn(place, names)} that our database doesn’t list: “${words}”.`;
}

/** Words that say what's in a place, but not that it's all, and the diets that never allow it. */
export function includes(
  place: LabelPlace,
  { sources, quote, sure }: Included,
  no: readonly string[],
  /** The claim is that it's in there, whatever else is. */
  claimed: boolean,
  names: Names,
): string {
  if (!sure) {
    return `“${quote}” may be about only some of ${whereIn(place, names)}, so no rule is drafted from it.`;
  }
  const what = `“${quote}” says ${whereIn(place, names)} ${include(names.inSentence(place.ingredient))} ${names.sources(sources)} but leaves the rest open`;
  const says = claimed
    ? `${what}. Every diet always excludes that, so a rule that names nothing else can only be stricter.`
    : `${what}, so no rule is drafted from it.`;
  return no.length > 0
    ? `${says} If it’s true, that’s a No for ${joinAnd(no)}, whatever the rest is.`
    : says;
}

export function carriedOver(place: LabelPlace, quote: string, names: Names): string {
  return `Left out: “${quote}” was read as about ${whereIn(place, names)}, but it names other ingredients.`;
}

/** Which products the evidence is about, next to those the shopper asked for. */
export function productsLine(
  products: { covers: string; named: string },
  asked: RequestedScope,
  brand: string | null,
): string {
  const named = products.named === '' ? '' : `“${products.named}”`;
  const asks = `“${scopeLabel(asked, brand)}”`;
  switch (products.covers) {
    case 'other_product':
      return `It’s about ${named || 'another product'}, not this product.`;
    case 'not_stated':
      return 'It doesn’t say which products it’s about.';
    case 'this_product':
      return asked === 'product'
        ? `It’s about this product${named && `, ${named}`}.`
        : `It names ${named || 'this product'} only, which is narrower than ${asks}.`;
    case 'product_line':
      return asked === 'brand'
        ? `It covers ${named || 'products like this one'}, which is narrower than ${asks}.`
        : `It covers ${named || 'products like this one'}.${asked === 'product' ? ' The rule drafted is for this product alone.' : ''}`;
    default:
      return `It covers ${named || 'everything from the brand'}.${asked === 'brand' ? '' : ' The rule drafted is for this product alone.'}`;
  }
}

/** The choices of the app's form, as the shopper read them. */
export function scopeLabel(scope: RequestedScope, brand: string | null): string {
  if (scope === 'product') return 'Just this product';
  const name = brand ?? 'the brand';
  return scope === 'product_line' ? `${name} products like this one` : `Everything from ${name}`;
}

/** A place a rule can't settle without also covering another the evidence doesn't. */
export function outOfReach(
  place: LabelPlace,
  reached: readonly LabelPlace[],
  names: Names,
): string {
  const others = reached.filter((p) => p.number !== place.number).map(placeName);
  return `A rule for ${whereIn(place, names)} would also cover ${joinAnd([...new Set(others)]) || 'other places on the list'}, which the evidence doesn’t, so none is drafted.`;
}

export function labelDiffers(quote: string): string {
  return `Our stored list doesn’t say “${quote}”, so the label has probably changed.`;
}

export function labelDisagrees(rule: SourceRule, names: Names): string {
  return `The label’s own words for the ${names.inSentence(rule.ingredient)} say otherwise, so both would count.`;
}

/** An active rule the suggested one would meet. */
export function relation(kind: RelationKind, rule: SourceRule, names: Names): string {
  const where = rule.within ? ` in the ${names.inSentence(rule.within)}` : '';
  const name = names.inSentence(rule.ingredient);
  const says = `${SCOPES[rule.scope]} that says the ${name}${where} ${come(name)} from ${names.said(rule)}`;
  switch (kind) {
    case 'disagrees':
      return `Conflicts with a rule for ${says}. Retire one of them.`;
    case 'overridden':
      return `A more specific rule counts instead: one for ${says}.`;
    case 'overrides':
      return `It would take over, for this product, from a rule for ${says}.`;
    case 'stale':
      return `Our rule for ${says} was checked against another version of the list. Check it again, or retire it.`;
    case 'same':
      return `There’s already a rule for ${says}.`;
    case 'agrees':
      return `It agrees with a rule for ${says}.`;
  }
}

const SCOPES: Record<SourceRule['scope'], string> = {
  product: 'this product',
  product_line: 'this product line',
  brand: 'this brand',
  manufacturer: 'this maker',
};

const LISTS: Record<string, string> = {
  label_photo: 'Label photo',
  usda: 'USDA list',
  open_food_facts: 'Open Food Facts list',
};

/** A suggested rule in words, as the mockup lists it. */
export function ruleRows(
  draft: {
    ingredient: string;
    within: string | undefined;
    comesFrom: readonly string[];
    contained: boolean;
  },
  context: ReviewContext,
  names: Names,
): { label: string; value: string }[] {
  const { productName, brandName, product, list } = context;
  const startsWithBrand =
    brandName !== null && productName?.toLowerCase().startsWith(brandName.toLowerCase());
  const name =
    [startsWithBrand ? null : brandName, productName].filter(Boolean).join(' ') || product.barcode;
  const within = draft.within === undefined ? '' : ` (in ${names.inSentence(draft.within)})`;
  return [
    { label: 'Scope', value: `Product: ${name} (${product.market ?? 'US'})` },
    { label: 'Ingredient', value: `${names.entry(draft.ingredient)}${within}` },
    {
      label: 'Fact',
      value: `${draft.contained ? 'Includes' : 'Comes from'} ${names.sources(draft.comesFrom)}`,
    },
    {
      label: 'Checked against',
      value: `${LISTS[list.source] ?? 'List'} from ${dayMonthYear(list.date)}`,
    },
  ];
}

/** "the enzymes in the cheese", or "the whey". */
function whereIn(place: LabelPlace, names: Names): string {
  const around = place.inside.at(-1);
  const name = `the ${names.inSentence(place.ingredient)}`;
  return around === undefined ? name : `${name} in the ${names.inSentence(around)}`;
}

/** Where a rule counts: "enzymes in the cheese", or "whey". */
export function spot(rule: { ingredient: string; within: string | null }, names: Names): string {
  const name = names.inSentence(rule.ingredient);
  return rule.within === null ? name : `${name} in the ${names.inSentence(rule.within)}`;
}

/**
 * What a rule says, for the owner to confirm: where the ingredient comes from, what that leaves
 * out, and every place on the list it counts for. A rule replaces the whole list of places the
 * ingredient can come from, so for a mixture it says that nothing else is in it. One that says the
 * maker uses them all says what that makes of it, since nothing else on the page would.
 */
export function ruleStatement(
  rule: { ingredient: string; within: string | null },
  { comesFrom, usesAll }: SaidSources,
  ruledOut: readonly string[],
  reached: readonly LabelPlace[],
  /** It can hold several sources at once, and (contained) the rule only says one is in there. */
  { several, contained }: { several: boolean; contained: boolean },
  names: Names,
): string {
  const name = names.inSentence(rule.ingredient);
  const start = upperFirst(`the ${spot(rule, names)}`);
  const places = [...new Set(reached.map(placeName))];
  const at = places.length > 0 ? ` On the list: ${joinAnd(places)}.` : '';
  if (usesAll) {
    const others = ruledOut.length === 0 ? '' : ` Nothing from ${names.sources(ruledOut)}.`;
    return (
      `${start} ${come(name)} from ${names.said({ comesFrom, usesAll })}.${others}` +
      ` It’s a No for any diet that avoids one of them.${at}`
    );
  }
  if (contained) {
    return `${start} ${include(name)} ${names.sources(comesFrom)}, whatever else is in there.${at}`;
  }
  const only = several ? 'from nothing but' : 'only from';
  const not =
    ruledOut.length === 0
      ? ''
      : ` ${several ? 'None of it is' : 'Not'} from ${names.sources(ruledOut)}.`;
  return `${start} ${come(name)} ${only} ${names.sources(comesFrom)}.${not}${at}`;
}

/** As printed: "enzymes in cheddar cheese". */
export function placeName(place: LabelPlace): string {
  return `“${[...place.path].reverse().join('” in “')}”`;
}

/** "the whey comes", "the enzymes come". */
function come(name: string): string {
  return name.endsWith('s') ? 'come' : 'comes';
}

/** "the sauce includes", "the natural flavors include". */
function include(name: string): string {
  return name.endsWith('s') ? 'include' : 'includes';
}

const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');

/** "Oct 20, 2026", or the text as it is when it isn't a date. */
function dayMonthYear(date: string): string {
  if (!isDate(date)) return date;
  const [year, month, day] = date.split('-').map(Number);
  return `${MONTHS[month! - 1]} ${day}, ${year}`;
}

/** A real date as YYYY-MM-DD. */
export function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** One line of text of a sensible length, without control characters. */
export function clean(text: string, max: number): string {
  const line = text
    .replace(/\p{C}+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

function upperFirst(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function lowerFirst(text: string): string {
  // "Vitamin D3" is "vitamin D3", and "BHA" stays.
  return /^[A-Z](?![A-Z])/.test(text) ? text[0]!.toLowerCase() + text.slice(1) : text;
}

function joinOr(words: readonly string[]): string {
  return join(words, 'or');
}

function joinAnd(words: readonly string[]): string {
  return join(words, 'and');
}

/** Category labels can have commas of their own, so a list that does uses semicolons. */
function join(words: readonly string[], word: 'and' | 'or'): string {
  if (words.length <= 1) return words[0] ?? '';
  const comma = words.some((w) => w.includes(',')) ? '; ' : ', ';
  if (words.length === 2 && comma === ', ') return `${words[0]} ${word} ${words[1]}`;
  return `${words.slice(0, -1).join(comma)}${comma === '; ' ? comma : ', '}${word} ${words.at(-1)}`;
}
