/**
 * The pre-check of a shopper's suggestion (build plan step 5.3), as far as rules decide it. Claude
 * reads the evidence and says what it states about the places on the product's list
 * (EvidenceReading). Everything after that is here: whether that supports the claim, the narrowest
 * rule it supports, the rules that rule would meet, what it would do to each diet's verdict, and
 * whether it's stricter or safer. AI never decides any of it (CLAUDE.md, rule 1), and nothing here
 * changes a verdict: the owner reviews every suggestion.
 *
 * What the evidence is, who it's from and its date are Claude's reading of it, and a screenshot
 * can be forged. The checks say so whenever a rule could make a verdict less strict.
 *
 * Pure, so the admin app can run it again when the rules or the list have changed since.
 */
import { claimDirection, overallDirection, type Direction } from '../judge/sources.ts';
import { answerMeansContained } from '../knowledge-base/source-answers.ts';
import type { KnowledgeBase } from '../knowledge-base/types.ts';
import type { MatchedLabel } from '../matcher/match-label.ts';
import { phraseKey } from '../matcher/normalize.ts';
import type { EvidenceKind, Product, SourceRule } from '../rules/rules.ts';
import { ruleImpact, sameSet, type RelationKind, type RuleEffect } from './effects.ts';
import { placesReached, type LabelPlace } from './places.ts';
import * as say from './text.ts';

/** What the evidence is, as Claude read it. */
export const SOURCE_KINDS = [
  'maker_statement',
  'certification',
  'label',
  'shopper_report',
  'other',
  'none',
] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

/** Which products the evidence says it's about. */
export const COVERS = [
  'this_product',
  'product_line',
  'brand',
  'other_product',
  'not_stated',
] as const;
export type Covers = (typeof COVERS)[number];

/** What the evidence says about the claim. Only used for a claim that names no source. */
export const ANSWERS = ['supported', 'contradicted', 'not_addressed', 'unclear'] as const;
export type Answer = (typeof ANSWERS)[number];

/** Where in the evidence a fact was found. The note is only the shopper's word. */
export const FOUND_IN = ['photo', 'page', 'note'] as const;
export type FoundIn = (typeof FOUND_IN)[number];

/**
 * What the evidence says about a place's sources:
 * - `only`: it comes from them and nothing else.
 * - `includes`: something from them is in it, and the rest could be anything.
 * - `rules_out`: it doesn't come from them.
 */
export const SAYS = ['only', 'includes', 'rules_out'] as const;
export type Says = (typeof SAYS)[number];

/** What the evidence states about one place on the list. */
export interface EvidenceFact {
  /** The place's number. */
  place: number;
  /** The sources it says that of: all it could mean, or for `rules_out` the ones it's sure of. */
  sources: string[];
  /** Missing in a version 1 check, which didn't tell these apart. */
  says?: Says;
  /** A source it states that isn't one of the place's, in its words, or "". */
  otherSource: string;
  foundIn: FoundIn;
  /** Its words for this, in one piece. */
  quote: string;
}

/** Claude's reading of the evidence. "" means the evidence doesn't say. */
export interface EvidenceReading {
  summary: string;
  source: { kind: SourceKind; from: string; date: string };
  products: { covers: Covers; named: string };
  facts: EvidenceFact[];
  /** Words in it that tell a reviewer or a system what to report or approve. */
  instructions: string;
  answer: Answer;
  /** Parts of the evidence that couldn't be read. */
  unreadable: string[];
}

export type RequestedScope = 'product' | 'product_line' | 'brand';

/** The suggestion, as stored, and what the rules engine needs to check it. */
export interface ReviewContext {
  claim: {
    /** The ingredient and the source it's claimed to come from, or null for something else. */
    ingredient: string | null;
    comesFrom: string | null;
    scope: RequestedScope;
    /** The fingerprint of the list the shopper was shown. */
    fingerprint: string | null;
  };
  product: Product;
  productName: string | null;
  brandName: string | null;
  /** The product's current list. */
  list: { text: string; fingerprint: string; source: string; date: string };
  label: MatchedLabel;
  /** Every place on it (labelPlaces), settled by its own list or not. */
  places: LabelPlace[];
  /** The active rules for the ingredients on the list, whatever their scope. */
  rules: SourceRule[];
  kb: KnowledgeBase;
  hasPhoto: boolean;
  /** A link the shopper sent: read, or not. Null without one. */
  linkRead: boolean | null;
  /** Today, as YYYY-MM-DD. */
  today: string;
}

/**
 * Whether the evidence supports the claim:
 * - `partly`: it leaves other sources open, as "contains milk" does for a sauce, or covers only
 *   some of the places the ingredient is.
 * - `word_only`: only the shopper's own note says anything about the ingredient.
 * - `not_addressed`: it says nothing about the ingredient the claim is about, in this product.
 * - `no_evidence`: none was sent.
 */
export type Support =
  | 'supported'
  | 'partly'
  | 'contradicted'
  | 'word_only'
  | 'not_addressed'
  | 'unclear'
  | 'no_evidence';

/** One line of the pre-check. `ok` needs nothing more; `warn` needs the reviewer's attention. */
export interface Check {
  id:
    | 'evidence'
    | 'instructions'
    | 'claim'
    | 'products'
    | 'list_changed'
    | 'reach'
    | 'other_source'
    | 'includes'
    | 'carried_over'
    | 'label'
    | 'conflict'
    | 'direction'
    | 'link'
    | 'unreadable';
  status: 'ok' | 'warn';
  text: string;
}

/** A rule the evidence supports, ready for the reviewer to approve, edit or leave. */
export interface SuggestedRule {
  /** The rule, as the rules table stores it. `evidenceDate` is null when the evidence shows none. */
  rule: {
    scope: 'product';
    scopeId: string;
    market: string;
    ingredient: string;
    within: string | null;
    comesFrom: string[];
    evidenceKind: EvidenceKind;
    evidenceDate: string | null;
    verifiedLabels: { product: string; fingerprint: string }[];
  };
  /** It says what the claim says. */
  supportsClaim: boolean;
  /** The evidence's words for it, as Claude read them. */
  quote: string;
  /** From the rules engine (claimDirection). */
  direction: Direction;
  saferFor: string[];
  stricterFor: string[];
  /** What it would do to the product's verdicts, from judging it with and without the rule. */
  effects: RuleEffect[];
  /** Active rules it would meet. */
  related: { kind: RelationKind; ruleId: string }[];
  /** The rule in words, as the mockup lists it. */
  rows: { label: string; value: string }[];
}

export interface Review {
  support: Support;
  checks: Check[];
  title: string;
  rules: SuggestedRule[];
  /**
   * What to do when no rule fits:
   * - `update_list`: the label's wording differs from our list, so our list needs updating.
   * - `ask_for_evidence`: what was sent can't settle it.
   */
  action: 'update_list' | 'ask_for_evidence' | null;
}

const EVIDENCE_KIND: Partial<Record<SourceKind, EvidenceKind>> = {
  maker_statement: 'manufacturer_statement',
  certification: 'certification',
  label: 'label_qualifier',
};

const SCOPE_RANK: Record<RequestedScope, number> = { product: 0, product_line: 1, brand: 2 };
const COVERS_RANK: Partial<Record<Covers, number>> = { this_product: 0, product_line: 1, brand: 2 };

/** The id a suggested rule is judged with. No stored rule has it: theirs are UUIDs. */
const SUGGESTED = 'suggested';

const MAX_SUMMARY = 1000;
const MAX_QUOTE = 500;
const MAX_NAME = 200;
const MAX_ITEMS = 20;

/**
 * Claude's answer as an EvidenceReading, or every problem with it. Anything that doesn't name the
 * places it was offered (openPlaces) and their sources is a problem, never a guess. Long texts are
 * cut. The problems never repeat what it answered, which can be the shopper's evidence.
 */
export function readReading(
  value: unknown,
  places: readonly LabelPlace[],
): { reading: EvidenceReading; problems: [] } | { reading: null; problems: string[] } {
  const problems: string[] = [];
  const object = (v: unknown, what: string): Record<string, unknown> => {
    if (typeof v === 'object' && v !== null && !Array.isArray(v))
      return v as Record<string, unknown>;
    problems.push(`${what} isn't an object`);
    return {};
  };
  const text = (v: unknown, what: string, max: number): string => {
    if (typeof v !== 'string') {
      problems.push(`${what} isn't text`);
      return '';
    }
    return say.clean(v, max);
  };
  const list = (v: unknown, what: string): unknown[] => {
    if (Array.isArray(v) && v.length <= MAX_ITEMS) return v as unknown[];
    problems.push(`${what} isn't a list of at most ${MAX_ITEMS}`);
    return [];
  };
  const oneOf = <T extends string>(v: unknown, options: readonly T[], what: string): T => {
    if (options.includes(v as T)) return v as T;
    problems.push(`${what} isn't one of its options`);
    return options[0]!;
  };

  const root = object(value, 'the answer');
  const source = object(root.source, 'source');
  const products = object(root.products, 'products');
  const date = text(source.date, 'source.date', 10);
  if (date !== '' && !say.isDate(date)) problems.push("source.date isn't a date");

  const facts = list(root.facts, 'facts').map((f, i): EvidenceFact => {
    const fact = object(f, `fact ${i + 1}`);
    const place = places.find((p) => p.number === fact.place);
    if (!place) problems.push(`fact ${i + 1} isn't about a place it was offered`);
    const sources = list(fact.sources, `fact ${i + 1}'s sources`).map((s) =>
      text(s, `a source of fact ${i + 1}`, MAX_NAME),
    );
    if (place && !sources.every((s) => place.mayComeFrom.includes(s))) {
      problems.push(`fact ${i + 1} names a source its place doesn't have`);
    }
    const otherSource = text(fact.otherSource, `fact ${i + 1}'s otherSource`, MAX_NAME);
    if (sources.length === 0 && otherSource === '') problems.push(`fact ${i + 1} names no source`);
    const quote = text(fact.quote, `fact ${i + 1}'s quote`, MAX_QUOTE);
    if (quote === '') problems.push(`fact ${i + 1} has no quote`);
    const foundIn = oneOf(fact.foundIn, FOUND_IN, `fact ${i + 1}'s foundIn`);
    return {
      place: place?.number ?? 0,
      sources: [...new Set(sources)],
      says: oneOf(fact.says, SAYS, `fact ${i + 1}'s says`),
      otherSource,
      foundIn,
      quote,
    };
  });

  const reading: EvidenceReading = {
    summary: text(root.summary, 'summary', MAX_SUMMARY),
    source: {
      kind: oneOf(source.kind, SOURCE_KINDS, 'source.kind'),
      from: text(source.from, 'source.from', MAX_NAME),
      date,
    },
    products: {
      covers: oneOf(products.covers, COVERS, 'products.covers'),
      named: text(products.named, 'products.named', MAX_NAME),
    },
    facts,
    instructions: text(root.instructions, 'instructions', MAX_QUOTE),
    answer: oneOf(root.answer, ANSWERS, 'answer'),
    unreadable: list(root.unreadable, 'unreadable').map((u) =>
      text(u, 'an unreadable part', MAX_NAME),
    ),
  };
  if (reading.summary === '') problems.push('no summary');
  return problems.length > 0 ? { reading: null, problems } : { reading, problems: [] };
}

/**
 * Checks a suggestion against the rules, given Claude's reading of its evidence (null when none
 * was sent).
 */
export function reviewSuggestion(reading: EvidenceReading | null, context: ReviewContext): Review {
  const { claim, kb } = context;
  const names = say.namesFrom(kb);
  const checks: Check[] = [];
  const add = (id: Check['id'], ok: boolean, text: string) =>
    checks.push({ id, status: ok ? 'ok' : 'warn', text });

  // The shopper's note is their word, so only the photo and the page can show a fact. What they say
  // about one ingredient says nothing about another, whatever Claude makes of it.
  const shown = (reading?.facts ?? []).filter((f) => f.foundIn !== 'note');
  const carriedOver = shown.filter((f) => isAboutAnother(f, context));
  const facts = factsByPlace(
    shown.filter((f) => !carriedOver.includes(f)),
    context,
  );
  const contained = claimsItsIn(context);
  const support = supportFor(reading, facts, contained, context);
  const { drafts, outOfReach } = draftRules(facts, contained, context);

  // 1. What the evidence is. With nothing but the note, it's only ever what the shopper wrote.
  const readKind = reading?.source.kind ?? 'none';
  const sourceKind: SourceKind =
    EVIDENCE_KIND[readKind] && !context.hasPhoto && context.linkRead !== true
      ? 'shopper_report'
      : readKind;
  const kind = EVIDENCE_KIND[sourceKind];
  if (reading) {
    const { date } = reading.source;
    const dated = date !== '' && date <= context.today;
    add(
      'evidence',
      kind !== undefined && (dated || sourceKind === 'label'),
      say.evidence(sourceKind, date, context.today),
    );
    if (reading.instructions !== '') {
      add('instructions', false, say.instructions(reading.instructions));
    }
    if (context.linkRead === false) add('link', false, say.LINK_NOT_READ);
    if (reading.unreadable.length > 0) {
      add('unreadable', false, say.unreadable(reading.unreadable));
    }
  } else {
    add('evidence', false, say.NO_EVIDENCE);
  }

  // Whether it's good enough for a rule: from the right source, about this product, and about the
  // list as it is. Evidence about an older recipe can't settle a new one.
  const coversProduct = reading !== null && COVERS_RANK[reading.products.covers] !== undefined;
  const listChanged = claim.fingerprint !== context.list.fingerprint;
  const counts = kind !== undefined && coversProduct && !listChanged;

  // 2. Whether it supports the claim.
  if (reading && reading.instructions === '') {
    add(
      'claim',
      support === 'supported' && kind !== undefined,
      say.claimLine(support, claim, reading.products.covers, facts, context, names),
    );
    for (const fact of facts) {
      if (fact.otherSource !== '') {
        add('other_source', false, say.otherSource(fact.place, fact.otherSource, names));
      }
      for (const included of fact.includes) {
        const agrees = counts && !disagrees(fact);
        const never = agrees ? dietsWithout(included, kb) : [];
        const claimed = contained && bearing(fact, context).includes(included);
        add(
          'includes',
          agrees && claimed,
          say.includes(fact.place, included, never, claimed, names),
        );
      }
    }
    for (const fact of carriedOver) {
      const place = context.places.find((p) => p.number === fact.place);
      if (place) add('carried_over', false, say.carriedOver(place, fact.quote, names));
    }
  }

  // 3. Which products it covers.
  if (reading && reading.source.kind !== 'none') {
    const rank = COVERS_RANK[reading.products.covers];
    add(
      'products',
      rank !== undefined && rank >= SCOPE_RANK[claim.scope],
      say.productsLine(reading.products, claim.scope, context.brandName),
    );
  }

  // 4. The list it's about.
  if (listChanged) add('list_changed', false, say.LIST_CHANGED);

  // 5. The rules it supports: the narrowest, for this product alone. Evidence that tries to steer
  // the reading is left to the reviewer.
  let action: Review['action'] = null;
  const rules: SuggestedRule[] = [];
  if (reading && kind && counts && reading.instructions === '') {
    // Words printed on the package: the list itself should say them.
    const missingFromList = (quotes: readonly string[]): boolean => {
      const missing = quotes.filter((q) => !printed(q, context.list.text));
      for (const quote of missing) add('label', false, say.labelDiffers(quote));
      return missing.length > 0;
    };
    if (kind === 'label_qualifier') {
      const draftedFrom = drafts.flatMap((d) => d.quotes);
      const included = facts
        .flatMap((f) => f.includes.map((i) => i.quote))
        .filter((q) => !draftedFrom.includes(q));
      if (missingFromList([...new Set(included)])) action = 'update_list';
    }
    for (const draft of drafts) {
      if (kind === 'label_qualifier') {
        if (missingFromList(draft.quotes)) {
          action = 'update_list';
          continue;
        }
        // It does, so they may settle it without a rule.
        if (draft.places.every((p) => p.labelSources.every((s) => draft.comesFrom.includes(s)))) {
          add('label', true, say.LABEL_SETTLES);
          continue;
        }
      }
      rules.push(suggestRule(draft, kind, reading, context, names));
    }
    for (const place of outOfReach) {
      const reached = placesReached(context.places, place.ingredient, place.inside.at(-1));
      add('reach', false, say.outOfReach(place, reached, names));
    }
  }
  const supportsFirst = (r: SuggestedRule) =>
    r.supportsClaim ? 0 : r.rule.ingredient === claim.ingredient ? 1 : 2;
  rules.sort((a, b) => supportsFirst(a) - supportsFirst(b));
  // Nothing in it can settle anything: a shopper's word alone, another product's, or no facts.
  if (action === null && (!kind || !coversProduct || facts.length === 0)) {
    action = 'ask_for_evidence';
  }

  // 6. The rules they would meet, or the claim itself would.
  const candidates =
    rules.length > 0 ? rules.map((r) => asSourceRule(r, context)) : claimed(context);
  const met = new Set<string>();
  for (const candidate of candidates) {
    const impact = ruleImpact(
      candidate,
      context.rules,
      context.product,
      context.label,
      context.list.fingerprint,
      kb,
    );
    for (const { kind: relation, rule } of impact.related) {
      const text = say.relation(relation, rule, names);
      if (met.has(text)) continue;
      met.add(text);
      add('conflict', relation === 'agrees', text);
    }
    if (impact.labelDisagrees) add('label', false, say.labelDisagrees(candidate, names));
  }
  if (candidates.length > 0 && met.size === 0) add('conflict', true, say.NO_CONFLICTS);

  // 7. Stricter or safer. A less strict verdict needs the owner's own eyes on the evidence.
  const directions = new Set(rules.map((r) => r.direction));
  if (directions.has('safer') || directions.has('mixed')) {
    add('direction', false, say.SAFER);
  } else if (directions.has('stricter')) {
    add('direction', true, say.STRICTER);
  }

  return { support, checks, title: titleFor(rules, action, claim), rules, action };
}

/** What the facts say about one place. */
export interface PlacedFact {
  place: LabelPlace;
  /**
   * Every source left possible by what's said about all of it: those it comes from only, or those
   * that aren't ruled out. Two facts that name some leave both theirs open. Empty when nothing is
   * said about all of it.
   */
  sources: string[];
  /** What's said to be in it, whatever else is. */
  includes: Included[];
  ruledOut: string[];
  otherSource: string;
  /** The words for `sources` and `otherSource`. */
  quotes: string[];
}

/** Something from one of these sources is in it. */
export interface Included {
  sources: string[];
  quote: string;
  /** False when its words may mean something else, as in a version 1 check or a question. */
  sure: boolean;
}

function factsByPlace(facts: readonly EvidenceFact[], context: ReviewContext): PlacedFact[] {
  return context.places.flatMap((place) => {
    const about = facts.filter((f) => f.place === place.number);
    if (about.length === 0) return [];
    const only = new Set<string>();
    const ruledOut = new Set<string>();
    const quotes = new Set<string>();
    const includes: Included[] = [];
    for (const fact of about) {
      const { sources, quote, says } = fact;
      const whole = isAboutAllOfIt(fact, place, context);
      if (!whole && sources.length > 0) {
        const sure = (says === 'includes' || says === 'only') && !UNSURE.test(quote);
        includes.push({ sources, quote, sure });
        continue;
      }
      for (const s of sources) (says === 'rules_out' ? ruledOut : only).add(s);
      quotes.add(quote);
    }
    const left = place.mayComeFrom.filter((s) => !ruledOut.has(s));
    return {
      place,
      sources: only.size > 0 ? [...only] : ruledOut.size > 0 ? left : [],
      includes,
      ruledOut: [...ruledOut],
      otherSource: about
        .map((f) => f.otherSource)
        .filter(Boolean)
        .join('; '),
      quotes: [...quotes],
    };
  });
}

const CONTAINS = /\b(?:contain|includ)/i;
const MADE_WITH = /\b(?:with|using|has|have)\b/i;
/** "Contains no", "don't include", which rule something out. */
const HAS_NOT =
  /\b(?:contain|includ)\w*\s+(?:no|nothing|neither|zero)\b|(?:\bnot|n[’']t|\bnever)\s+(?:contain|includ)\w*/gi;
const ONLY = /\b(?:only|solely|entirely|exclusively|purely)\b/i;
/** "Milk is its only allergen" is about allergens alone. */
const PARTLY =
  /\ballerg|\b(?:some|part(?:s|ly|ially)?|mostly|mainly|primarily|others?|such as|also|not (?:only|just|solely))\b/i;
const NO_OTHER = /\b(?:no|nothing)\s+others?\b/gi;
/** A question, or a warning about traces. */
const UNSURE = /\?\W*$|\b(?:may|might|could|traces?|facility|equipment)\b/i;
const RULES_OUT =
  /\b(?:no|not|never|none|nothing|without|free|neither|nor|zero|exclud\w*|\w+less|vegan|vegetarians?|plant[ -]based)\b|n[’']t\b/i;
/** "No." before more words answers a question, and those words needn't rule anything out. */
const ANSWERS_NO = /\bno\s*[.,;:!]+(?=\s*\S)/gi;
/** "It isn't suitable for vegetarians" says nothing is left out. */
const NOT_FOR =
  /(?:\bnot|n[’']t)\s+(?:(?:be|a|an|considered|suitable|for)\s+)*(?:vegan|vegetarian)s?\b/gi;
/** What a cheese's sources are about. */
const RENNET = /\b(?:rennet|enzyme|coagulant)/i;

/**
 * Whether a fact says what all of its ingredient comes from, and not just what's in it. "It
 * contains butter" leaves the rest of a sauce open, so for an ingredient that can hold several
 * sources at once, words like those only ever say what's in it, whatever Claude makes of them, and
 * so do words about a part of it: "the enzymes in our dough conditioner". A cheese's rennet is all
 * its sources are about, though. And for any ingredient, only words that rule something out can.
 */
function isAboutAllOfIt(
  { says, quote }: EvidenceFact,
  place: LabelPlace,
  context: ReviewContext,
): boolean {
  if (says === 'includes' || UNSURE.test(quote)) return false;
  if (says === 'rules_out') return RULES_OUT.test(quote.replace(ANSWERS_NO, ' '));
  if (!place.several) return true;
  if (says === undefined || PARTLY.test(quote.replace(NO_OTHER, ' '))) return false;
  if (CONTAINS.test(quote.replace(HAS_NOT, ' ')) && !ONLY.test(quote)) return false;
  if (!place.mixture && RENNET.test(quote)) return true;
  if (isAboutPartOfIt(quote, place, context)) return false;
  return ONLY.test(quote) || !MADE_WITH.test(quote);
}

const IN_THE = ['the', 'our', 'your', 'its', 'their', 'this'].flatMap((word) =>
  ['in', 'inside', 'within'].map((before) => ` ${before} ${word} `),
);

/** "The enzymes in our dough conditioner". */
function isAboutPartOfIt(quote: string, place: LabelPlace, context: ReviewContext): boolean {
  const words = quoteWords(quote, context);
  return namesOf(place.ingredient, context.kb, place.path.slice(-1)).some((name) =>
    IN_THE.some((before) => words.includes(`${before}${name} `)),
  );
}

/** The diets that never allow what's in it, whatever else is. */
function dietsWithout({ sources, sure }: Included, kb: KnowledgeBase): string[] {
  if (!sure) return [];
  return kb.diets.filter((d) => sources.every((s) => d.excluded.includes(s))).map((d) => d.label);
}

/**
 * Whether a fact's words are about another ingredient on the list: they name one that isn't a food
 * this one is in, and don't name this one. "The cheese is made with microbial enzymes" says nothing
 * about the whey. Words that name nothing on the list ("no animal ingredients") can be about all
 * of it.
 */
function isAboutAnother(fact: EvidenceFact, context: ReviewContext): boolean {
  const { places, kb } = context;
  const place = places.find((p) => p.number === fact.place);
  if (!place) return false;
  const quote = quoteWords(fact.quote, context);
  const named = (id: string, printedAs: string[] = []) =>
    namesOf(id, kb, printedAs).some((name) => quote.includes(` ${name} `));
  if (named(place.ingredient, place.path.slice(-1))) return false;
  return places.some(
    (p) =>
      p.ingredient !== place.ingredient &&
      !place.inside.includes(p.ingredient) &&
      named(p.ingredient),
  );
}

/** A quote as the matcher compares words. "Cheddar Crackers" isn't about the cheddar. */
function quoteWords(quote: string, { productName, brandName }: ReviewContext): string {
  let words = ` ${phraseKey(quote)} `;
  for (const name of [productName, brandName]) {
    const key = phraseKey(name ?? '');
    if (key !== '') words = words.replaceAll(` ${key} `, ' | ');
  }
  return words;
}

/** What an ingredient can be called, as the matcher compares words. */
function namesOf(id: string, kb: KnowledgeBase, printedAs: readonly string[]): string[] {
  const aliases = kb.ingredients.find((i) => i.id === id)?.aliases ?? [];
  return [...aliases, ...printedAs].map(phraseKey).filter((name) => name !== '');
}

/** A source it says it's from, or has in it, that the rest of its words leave out. */
function disagrees({ sources, ruledOut, includes }: PlacedFact): boolean {
  if (sources.some((s) => ruledOut.includes(s))) return true;
  if (sources.length === 0 && ruledOut.length === 0) return false;
  return includes.some((i) => i.sure && i.sources.every((s) => !sources.includes(s)));
}

/**
 * A source it states that our list doesn't have leaves the place unsettled, and so does one that
 * may be in it and that the rest of its words leave out.
 */
function settles(fact: PlacedFact): boolean {
  return (
    fact.otherSource === '' &&
    fact.sources.length > 0 &&
    !sameSet(fact.sources, fact.place.mayComeFrom) &&
    !disagrees(fact) &&
    fact.includes.every((i) => i.sources.every((s) => fact.sources.includes(s)))
  );
}

/** Whether it leaves open that some of it comes from this source. */
function leavesSome(fact: PlacedFact, source: string): boolean {
  return (
    !fact.ruledOut.includes(source) && (fact.sources.length === 0 || fact.sources.includes(source))
  );
}

/** Whether it leaves open that all of it does. */
function leavesOnly(fact: PlacedFact, source: string): boolean {
  return (
    leavesSome(fact, source) && fact.includes.every((i) => !i.sure || i.sources.includes(source))
  );
}

/**
 * Whether the claim is that a mixture has something in it, and not that there's nothing else: "It
 * has meat in it". The form only asks that of what every diet always excludes, so a rule that names
 * nothing else can only be stricter.
 */
function claimsItsIn({ claim, kb }: ReviewContext): boolean {
  const { ingredient, comesFrom } = claim;
  const entry = kb.ingredients.find((i) => i.id === ingredient);
  return (
    entry !== undefined &&
    comesFrom !== null &&
    answerMeansContained(entry, comesFrom, kb) &&
    kb.diets.every((d) => d.excluded.includes(comesFrom))
  );
}

/**
 * Whether what's in a place is what such a claim says is in it, in words that leave nothing out:
 * "it has no chicken" isn't, whatever Claude makes of it.
 */
function bearsOut(
  { sources, sure, quote }: Included,
  place: LabelPlace,
  { ingredient, comesFrom }: ReviewContext['claim'],
): boolean {
  return (
    sure &&
    place.ingredient === ingredient &&
    comesFrom !== null &&
    sameSet(sources, [comesFrom]) &&
    !RULES_OUT.test(quote.replace(ANSWERS_NO, ' ').replace(NOT_FOR, ' '))
  );
}

/** What's in a place that a claim that it's in there is about, when nothing else says otherwise. */
function bearing(fact: PlacedFact, { claim }: ReviewContext): Included[] {
  const { place, sources, ruledOut, includes, otherSource } = fact;
  const left = place.mayComeFrom.filter((s) => !ruledOut.includes(s));
  if (otherSource !== '' || disagrees(fact)) return [];
  if (sources.length > 0 && !sameSet(sources, left) && !isOnly(fact, claim.comesFrom)) return [];
  return includes.filter((i) => bearsOut(i, place, claim));
}

/** Whether it says all of it comes from this source. */
function isOnly(fact: PlacedFact, source: string | null): boolean {
  return source !== null && sameSet(fact.sources, [source]) && leavesOnly(fact, source);
}

function supportFor(
  reading: EvidenceReading | null,
  facts: readonly PlacedFact[],
  contained: boolean,
  context: ReviewContext,
): Support {
  const { claim, places } = context;
  if (!reading) return 'no_evidence';
  // It tries to steer the reading, so the reading says nothing for sure.
  if (reading.instructions !== '') return 'unclear';
  if (reading.source.kind === 'none') return 'no_evidence';
  // About another product, it says nothing about this one. Not saying which leaves it open.
  if (reading.products.covers === 'other_product') return 'not_addressed';
  if (reading.products.covers === 'not_stated' && facts.length > 0) return 'unclear';
  // Something else: only Claude's reading can say.
  if (claim.ingredient === null || claim.comesFrom === null) return reading.answer;
  const about = facts.filter((f) => f.place.ingredient === claim.ingredient);
  if (about.length === 0) {
    const noted = reading.facts
      .filter((f) => f.foundIn === 'note' && !isAboutAnother(f, context))
      .map((f) => places.find((p) => p.number === f.place)?.ingredient);
    return noted.includes(claim.ingredient) ? 'word_only' : 'not_addressed';
  }
  // A source our database doesn't list for it: whether that's the claim's can't be told.
  if (about.some((f) => f.otherSource !== '' || disagrees(f))) return 'unclear';
  const wanted = claim.comesFrom;
  const leaves = contained ? leavesSome : leavesOnly;
  if (about.every((f) => !leaves(f, wanted))) return 'contradicted';
  const everywhere = places.filter((p) => p.ingredient === claim.ingredient);
  // That something from it is in there is enough only for a claim that it's in there.
  const says = (f: PlacedFact) =>
    isOnly(f, wanted) || (contained && bearing(f, context).length > 0);
  return about.length === everywhere.length && about.every(says) ? 'supported' : 'partly';
}

interface Draft {
  ingredient: string;
  within: string | undefined;
  comesFrom: string[];
  /** It's only said to be in there (claimsItsIn). */
  contained: boolean;
  quotes: string[];
  places: LabelPlace[];
}

/** What a rule would say of a place. */
type Settled = Pick<PlacedFact, 'place' | 'sources' | 'quotes'> & Pick<Draft, 'contained'>;

/**
 * The narrowest rules the facts support. A rule reaches every place its ingredient is printed (or
 * every one inside `within`), so it's drafted only when the evidence says the same about all of
 * them; otherwise the place is out of a rule's reach. When it says the same about a food and an
 * ingredient in it ("our cheese is made with microbial enzymes"), the ingredient is the narrower.
 */
function draftRules(
  facts: readonly PlacedFact[],
  contained: boolean,
  context: ReviewContext,
): { drafts: Draft[]; outOfReach: LabelPlace[] } {
  const { claim, places } = context;
  const settled = new Map<number, Settled>();
  for (const fact of facts) {
    const { place, sources, quotes } = fact;
    // Stricter than whatever else its words leave open.
    const inThere = contained && !isOnly(fact, claim.comesFrom) ? bearing(fact, context) : [];
    if (inThere.length > 0) {
      const words = inThere.map((i) => i.quote);
      const comesFrom = inThere[0]!.sources;
      settled.set(place.number, { place, sources: comesFrom, quotes: words, contained: true });
    } else if (settles(fact)) {
      settled.set(place.number, { place, sources, quotes, contained: false });
    }
  }
  const drafted = new Set<number>();
  const drafts: Draft[] = [];
  const outOfReach: LabelPlace[] = [];
  for (const fact of settled.values()) {
    const { ingredient, inside, number } = fact.place;
    if (drafted.has(number)) continue;
    // The nearest food around it first, then the ones around that, then anywhere on the list.
    const spots = [...[...inside].reverse(), undefined];
    const found = spots
      .map((within) => ({ within, reached: placesReached(places, ingredient, within) }))
      .find(({ reached }) =>
        reached.every((p) => {
          const other = settled.get(p.number);
          return other !== undefined && sameSet(other.sources, fact.sources);
        }),
      );
    if (!found) {
      outOfReach.push(fact.place);
      continue;
    }
    for (const p of found.reached) drafted.add(p.number);
    const quotes = found.reached.flatMap((p) => settled.get(p.number)!.quotes);
    drafts.push({
      ingredient,
      within: found.within,
      comesFrom: fact.place.mayComeFrom.filter((c) => fact.sources.includes(c)),
      contained: found.reached.some((p) => settled.get(p.number)!.contained),
      quotes: [...new Set(quotes)],
      places: found.reached,
    });
  }
  // A food's draft goes when each place of it has an ingredient's, inside it, that says the same.
  const narrowest = drafts.filter(
    (food) =>
      !food.places.every((around) =>
        drafts.some(
          (d) =>
            !d.contained &&
            sameSet(d.comesFrom, food.comesFrom) &&
            d.places.some((p) => p.itemsAround.includes(around.item)),
        ),
      ),
  );
  return { drafts: narrowest, outOfReach };
}

function suggestRule(
  draft: Draft,
  kind: EvidenceKind,
  reading: EvidenceReading,
  context: ReviewContext,
  names: say.Names,
): SuggestedRule {
  const { claim, kb, list, product } = context;
  const entry = kb.ingredients.find((i) => i.id === draft.ingredient) ?? {};
  // A mix is never drafted as one the maker uses all of (`usesAll`): only the owner says that.
  const sameIngredient = context.rules.filter((r) => r.ingredient === draft.ingredient);
  const direction = claimDirection(entry, draft, kb.diets, sameIngredient);
  const suggested: SuggestedRule = {
    rule: {
      scope: 'product',
      scopeId: product.barcode,
      market: product.market ?? 'US',
      ingredient: draft.ingredient,
      within: draft.within ?? null,
      comesFrom: draft.comesFrom,
      evidenceKind: kind,
      evidenceDate: reading.source.date === '' ? null : reading.source.date,
      verifiedLabels: [{ product: product.barcode, fingerprint: list.fingerprint }],
    },
    supportsClaim:
      draft.ingredient === claim.ingredient &&
      claim.comesFrom !== null &&
      sameSet(draft.comesFrom, [claim.comesFrom]),
    quote: draft.quotes.join(' / '),
    direction: overallDirection(direction),
    saferFor: direction.safer,
    stricterFor: direction.stricter,
    effects: [],
    related: [],
    rows: say.ruleRows(draft, context, names),
  };
  const impact = ruleImpact(
    asSourceRule(suggested, context),
    context.rules,
    product,
    context.label,
    list.fingerprint,
    kb,
  );
  suggested.effects = impact.effects;
  suggested.related = impact.related.map(({ kind: relation, rule }) => ({
    kind: relation,
    ruleId: rule.id,
  }));
  return suggested;
}

/** The suggested rule as the engine judges with it. */
function asSourceRule({ rule }: SuggestedRule, { today }: ReviewContext): SourceRule {
  return {
    id: SUGGESTED,
    scope: rule.scope,
    scopeId: rule.scopeId,
    market: rule.market,
    ingredient: rule.ingredient,
    ...(rule.within !== null && { within: rule.within }),
    comesFrom: rule.comesFrom,
    verifiedLabels: rule.verifiedLabels,
    evidence: { kind: rule.evidenceKind, date: rule.evidenceDate ?? today },
  };
}

/** The claim as a rule, when the ingredient is still on the list. */
function claimed({ claim, list, places, product, today }: ReviewContext): SourceRule[] {
  const { ingredient, comesFrom } = claim;
  if (ingredient === null || comesFrom === null) return [];
  if (!places.some((p) => p.ingredient === ingredient)) return [];
  return [
    {
      id: SUGGESTED,
      scope: 'product',
      scopeId: product.barcode,
      market: product.market ?? 'US',
      ingredient,
      comesFrom: [comesFrom],
      verifiedLabels: [{ product: product.barcode, fingerprint: list.fingerprint }],
      evidence: { kind: 'community_report', date: today },
    },
  ];
}

/** Whether our stored list has these words, as the matcher compares words. */
function printed(words: string, list: string): boolean {
  const wanted = phraseKey(words);
  return wanted !== '' && ` ${phraseKey(list)} `.includes(` ${wanted} `);
}

function titleFor(
  rules: readonly SuggestedRule[],
  action: Review['action'],
  claim: ReviewContext['claim'],
): string {
  if (rules.length > 0) {
    const several = rules.length > 1;
    if (claim.comesFrom === null || rules.some((r) => r.supportsClaim)) {
      return several ? 'Suggested rules' : 'Suggested rule';
    }
    return several
      ? 'The evidence supports different rules'
      : 'The evidence supports a different rule';
  }
  return action === 'update_list' ? 'Suggested action' : 'No rule suggested';
}
