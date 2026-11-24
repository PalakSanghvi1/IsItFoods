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

/** What the evidence states about one place on the list. */
export interface EvidenceFact {
  /** The place's number. */
  place: number;
  /** Every one of the place's sources that the evidence leaves possible. */
  sources: string[];
  /** A source it states that isn't one of the place's, in its words, or "". */
  otherSource: string;
  /** Its words for this. */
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
 * - `partly`: it leaves other sources open, or covers only some of the places the ingredient is.
 * - `not_addressed`: it says nothing about the ingredient the claim is about.
 * - `no_evidence`: none was sent.
 */
export type Support =
  'supported' | 'partly' | 'contradicted' | 'not_addressed' | 'unclear' | 'no_evidence';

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
 * cut.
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
    problems.push(`${what} "${String(v)}" isn't one of its options`);
    return options[0]!;
  };

  const root = object(value, 'the answer');
  const source = object(root.source, 'source');
  const products = object(root.products, 'products');
  const date = text(source.date, 'source.date', 10);
  if (date !== '' && !say.isDate(date)) problems.push(`source.date "${date}" isn't a date`);

  const facts = list(root.facts, 'facts').map((f, i): EvidenceFact => {
    const fact = object(f, `fact ${i + 1}`);
    const place = places.find((p) => p.number === fact.place);
    if (!place) problems.push(`fact ${i + 1} is about place "${String(fact.place)}"`);
    const sources = list(fact.sources, `fact ${i + 1}'s sources`).map((s) =>
      text(s, `a source of fact ${i + 1}`, MAX_NAME),
    );
    for (const s of sources) {
      if (place && !place.mayComeFrom.includes(s)) {
        problems.push(`fact ${i + 1} says place ${place.number} comes from "${s}"`);
      }
    }
    const otherSource = text(fact.otherSource, `fact ${i + 1}'s otherSource`, MAX_NAME);
    if (sources.length === 0 && otherSource === '') problems.push(`fact ${i + 1} names no source`);
    const quote = text(fact.quote, `fact ${i + 1}'s quote`, MAX_QUOTE);
    if (quote === '') problems.push(`fact ${i + 1} has no quote`);
    return { place: place?.number ?? 0, sources: [...new Set(sources)], otherSource, quote };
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

  const facts = factsByPlace(reading?.facts ?? [], context.places);
  const support = supportFor(reading, facts, context);
  const { drafts, outOfReach } = draftRules(facts, context.places);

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

  // 2. Whether it supports the claim.
  if (reading && reading.instructions === '') {
    add('claim', support === 'supported', say.claimLine(support, claim, facts, context, names));
    for (const fact of facts) {
      if (fact.otherSource !== '') {
        add('other_source', false, say.otherSource(fact.place, fact.otherSource, names));
      }
    }
  }

  // 3. Which products it covers.
  const coversProduct = reading !== null && COVERS_RANK[reading.products.covers] !== undefined;
  if (reading && reading.source.kind !== 'none') {
    const rank = COVERS_RANK[reading.products.covers];
    add(
      'products',
      rank !== undefined && rank >= SCOPE_RANK[claim.scope],
      say.productsLine(reading.products, claim.scope, context.brandName),
    );
  }

  // 4. The list it's about. Evidence about an older recipe can't settle a new one.
  const listChanged = claim.fingerprint !== context.list.fingerprint;
  if (listChanged) add('list_changed', false, say.LIST_CHANGED);

  // 5. The rules it supports: the narrowest, for this product alone. Evidence that tries to steer
  // the reading is left to the reviewer.
  let action: Review['action'] = null;
  const rules: SuggestedRule[] = [];
  if (reading && kind && coversProduct && !listChanged && reading.instructions === '') {
    for (const draft of drafts) {
      if (kind === 'label_qualifier') {
        // Words printed on the package: the list itself should say them, and then they may settle
        // it without a rule.
        if (!printed(draft.quote, context.list.text)) {
          action = 'update_list';
          add('label', false, say.labelDiffers(draft.quote));
          continue;
        }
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

/** A fact with its place. Two facts about one place leave both their sources open. */
export interface PlacedFact {
  place: LabelPlace;
  sources: string[];
  otherSource: string;
  quote: string;
}

function factsByPlace(facts: readonly EvidenceFact[], places: readonly LabelPlace[]): PlacedFact[] {
  const byPlace = new Map<number, PlacedFact>();
  for (const fact of facts) {
    const place = places.find((p) => p.number === fact.place);
    if (!place) continue;
    const known = byPlace.get(place.number);
    byPlace.set(place.number, {
      place,
      sources: [...new Set([...(known?.sources ?? []), ...fact.sources])],
      otherSource: [known?.otherSource, fact.otherSource].filter(Boolean).join('; '),
      quote: [known?.quote, fact.quote].filter(Boolean).join(' … '),
    });
  }
  return [...byPlace.values()].sort((a, b) => a.place.number - b.place.number);
}

/** A source it states that our list doesn't have leaves the place unsettled. */
function settles(fact: PlacedFact): boolean {
  return (
    fact.otherSource === '' &&
    fact.sources.length > 0 &&
    !sameSet(fact.sources, fact.place.mayComeFrom)
  );
}

function supportFor(
  reading: EvidenceReading | null,
  facts: readonly PlacedFact[],
  { claim, places }: ReviewContext,
): Support {
  if (!reading) return 'no_evidence';
  // It tries to steer the reading, so the reading says nothing for sure.
  if (reading.instructions !== '') return 'unclear';
  if (reading.source.kind === 'none') return 'no_evidence';
  // Something else: only Claude's reading can say.
  if (claim.ingredient === null || claim.comesFrom === null) return reading.answer;
  const about = facts.filter((f) => f.place.ingredient === claim.ingredient);
  if (about.length === 0) return 'not_addressed';
  // A source our database doesn't list for it: whether that's the claim's can't be told.
  if (about.some((f) => f.otherSource !== '')) return 'unclear';
  const wanted = claim.comesFrom;
  if (about.every((f) => !f.sources.includes(wanted))) return 'contradicted';
  const everywhere = places.filter((p) => p.ingredient === claim.ingredient);
  return about.length === everywhere.length && about.every((f) => sameSet(f.sources, [wanted]))
    ? 'supported'
    : 'partly';
}

interface Draft {
  ingredient: string;
  within: string | undefined;
  comesFrom: string[];
  quote: string;
  places: LabelPlace[];
}

/**
 * The narrowest rules the facts support. A rule reaches every place its ingredient is printed (or
 * every one inside `within`), so it's drafted only when the evidence says the same about all of
 * them; otherwise the place is out of a rule's reach. When it says the same about a food and an
 * ingredient in it ("our cheese is made with microbial enzymes"), the ingredient is the narrower.
 */
function draftRules(
  facts: readonly PlacedFact[],
  places: readonly LabelPlace[],
): { drafts: Draft[]; outOfReach: LabelPlace[] } {
  const settled = new Map(facts.filter(settles).map((f) => [f.place.number, f]));
  const drafted = new Set<number>();
  const drafts: Draft[] = [];
  const outOfReach: LabelPlace[] = [];
  for (const fact of settled.values()) {
    const { ingredient, inside, number } = fact.place;
    if (drafted.has(number)) continue;
    const narrower = [...settled.values()].some(
      (f) => isInside(f.place, fact.place) && sameSet(f.sources, fact.sources),
    );
    if (narrower) continue;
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
    const quotes = found.reached.map((p) => settled.get(p.number)!.quote);
    drafts.push({
      ingredient,
      within: found.within,
      comesFrom: fact.place.mayComeFrom.filter((c) => fact.sources.includes(c)),
      quote: [...new Set(quotes)].join(' … '),
      places: found.reached,
    });
  }
  return { drafts, outOfReach };
}

/** Whether one place is printed inside another. */
function isInside(place: LabelPlace, around: LabelPlace): boolean {
  return (
    place.path.length > around.path.length &&
    place.number > around.number &&
    around.path.every((text, i) => place.path[i] === text)
  );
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
  const ruleSources = context.rules
    .filter((r) => r.ingredient === draft.ingredient)
    .map((r) => r.comesFrom);
  const direction = claimDirection(entry, draft.comesFrom, kb.diets, ruleSources);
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
    quote: draft.quote,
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
