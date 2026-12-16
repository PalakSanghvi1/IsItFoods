/**
 * Writing a brand rule: what it says, the products its names and makers take in, and what each
 * product's answers would become. The rules engine checks each product on its own list (checkMember),
 * exactly as the admin-review function does before it stores one, so what's sent for each is the key
 * of what was on screen (memberKey). Plain and tested.
 */
import {
  BRAND_RULE_EVIDENCE_KINDS,
  brandEvidenceProblems,
  brandRuleProblems,
  brandTakesIn,
  checkMember,
  contentHash,
  isException,
  memberRules,
  normalizeBarcode,
  readMember,
  validateRules,
  type BrandEvidence,
  type BrandRule,
  type EvidenceKind,
  type KnowledgeBase,
  type KnowledgeBaseRelease,
  type MemberCheck,
  type MemberProduct,
  type NotTakenIn,
  type ReadMember,
  type RuleEffect,
  type SourceRule,
} from '@isitfoods/engine';
import type { BrandRuleRow, ProductFacts, RuleRow, SentException } from '../api/types.ts';
import { joinAnd } from './format.ts';
import { reusableEvidence } from './more.ts';
import { productTitle } from './queue.ts';
import { presetName, sourceRule, spotsOn, type Spot } from './review.ts';

// What it says

/** A brand rule as it's stored, or would be. */
export interface Stated {
  name: string;
  rule: BrandRule;
  evidence: BrandEvidence;
}

/** An exception as it's typed. */
export interface TypedException {
  by: 'words' | 'barcode';
  text: string;
  why: 'evidence' | 'look_alike';
  note: string;
}

/** A brand rule as it's typed, before it's stored. */
export interface Typed {
  name: string;
  brandTexts: string[];
  brandOwners: string[];
  spot: { ingredient: string; within: string | null } | null;
  comesFrom: string[];
  /** The maker uses every one of them, and doesn't say which product has which. */
  usesAll: boolean;
  evidence: { kind: EvidenceKind | null; date: string; link: string; note: string };
  exceptions: TypedException[];
}

export const BLANK: Typed = {
  name: '',
  brandTexts: [],
  brandOwners: [],
  spot: null,
  comesFrom: [],
  usesAll: false,
  evidence: { kind: null, date: '', link: '', note: '' },
  exceptions: [],
};

/**
 * A brand rule started from a product's rule whose evidence can be about the whole brand: what that
 * rule says, and its evidence. Its names and makers are still the owner's to tick. Null for another
 * kind of rule.
 */
export function startFrom(rule: RuleRow): { search: string; typed: Typed } | null {
  const evidence = reusableEvidence(rule);
  if (typeof evidence === 'string' || !BRAND_RULE_EVIDENCE_KINDS.includes(evidence.kind)) {
    return null;
  }
  return {
    search: rule.product?.brand ?? '',
    typed: {
      ...BLANK,
      spot: { ingredient: rule.ingredient_id, within: rule.within_ingredient_id },
      comesFrom: rule.comes_from,
      usesAll: rule.uses_all ?? false,
      evidence: { kind: evidence.kind, date: evidence.date, ...evidence.own },
    },
  };
}

/**
 * What's typed as it will be stored, or what's missing. The evidence is trimmed here, since a
 * product's key has it word for word and the database keeps it trimmed.
 */
export function stated(
  typed: Typed,
  kb: KnowledgeBase,
  today: string,
): { stated: Stated; exceptions: SentException[]; problems: [] } | { problems: string[] } {
  const problems: string[] = [];
  const { spot } = typed;
  const name = typed.name.trim();
  if (name === '') problems.push('Give the brand’s name.');
  if (spot === null) problems.push('Pick the ingredient.');
  const kind = typed.evidence.kind;
  if (kind === null) problems.push('Say what the evidence is.');
  const exceptions = typed.exceptions.map(sentException);
  problems.push(...exceptions.filter((e) => typeof e === 'string'));
  const sent = exceptions.filter((e) => typeof e !== 'string');
  if (new Set(sent.map(exceptionKey)).size !== sent.length) {
    problems.push('An exception is listed twice.');
  }
  if (spot === null || kind === null) return { problems };

  const evidence: BrandEvidence = {
    kind,
    date: typed.evidence.date,
    link: typed.evidence.link.trim() || null,
    note: typed.evidence.note.trim() || null,
  };
  const rule: BrandRule = {
    brandTexts: typed.brandTexts,
    brandOwners: typed.brandOwners,
    market: 'US',
    ingredient: spot.ingredient,
    ...(spot.within !== null && { within: spot.within }),
    comesFrom: typed.comesFrom,
    ...(typed.usesAll && { usesAll: true }),
    evidence: { kind, date: evidence.date },
    exceptions: sent.map(asException),
  };
  problems.push(
    ...brandRuleProblems(rule, kb),
    ...brandEvidenceProblems(evidence, today),
    ...sourceProblems(rule, kb),
  );
  if (problems.length > 0) return { problems: [...new Set(problems)] };
  return { stated: { name, rule, evidence }, exceptions: sent, problems: [] };
}

/** A stored brand rule, as the function reads it. */
export function storedRule(row: BrandRuleRow): Stated {
  const { kind, date, link, note } = row.evidence;
  return {
    name: row.name,
    rule: {
      brandTexts: row.brand_texts,
      brandOwners: row.brand_owners,
      market: row.market,
      ingredient: row.ingredient_id,
      ...(row.within_ingredient_id !== null && { within: row.within_ingredient_id }),
      comesFrom: row.comes_from,
      ...(row.uses_all && { usesAll: true }),
      evidence: { kind, date },
      exceptions: row.exceptions.map((x) =>
        x.barcode !== null ? { barcode: x.barcode } : { words: x.words ?? '' },
      ),
    },
    evidence: { kind, date, link, note },
  };
}

/** An exception as it's sent, or what's wrong with it. */
export function sentException(typed: TypedException): SentException | string {
  const text = typed.text.trim();
  const note = typed.note.trim();
  if (text === '') return 'Say which product or words an exception is about.';
  if (note === '') return `Say why “${text}” is an exception.`;
  if (typed.by === 'words') {
    return /[\p{L}\p{N}]/u.test(text)
      ? { words: text, why: typed.why, note }
      : 'An exception’s words need a letter or a digit.';
  }
  const barcode = normalizeBarcode(text.replace(/[\s-]/g, ''));
  return barcode === undefined
    ? `“${text}” isn’t a whole barcode. Check its numbers.`
    : { barcode, why: typed.why, note };
}

export function asException(sent: SentException): { barcode: string } | { words: string } {
  return 'barcode' in sent ? { barcode: sent.barcode } : { words: sent.words };
}

/** The products an exception keeps out, of those the names and makers take in. */
export function keptOut(
  sent: SentException,
  products: readonly BrandProductRead[],
  names: Pick<BrandRule, 'brandTexts' | 'brandOwners'>,
): BrandProductRead[] {
  const all = { ...names, market: 'US', exceptions: [] };
  return products.filter(
    ({ read }) =>
      isException(asException(sent), read.facts) && brandTakesIn(all, read.facts).takenIn,
  );
}

const exceptionKey = (sent: SentException) =>
  'barcode' in sent ? sent.barcode : sent.words.toLowerCase();

/**
 * Some, not all, of the places our database lists, as the function checks. That the maker uses all of
 * them says something even when it's every one.
 */
function sourceProblems(rule: BrandRule, kb: KnowledgeBase): string[] {
  const offered = kb.ingredients.find((i) => i.id === rule.ingredient)?.mayComeFrom ?? [];
  if (rule.comesFrom.length === 0 || rule.usesAll) return [];
  return offered.every((c) => rule.comesFrom.includes(c))
    ? ['That’s every place it can come from, so the brand rule would say nothing.']
    : [];
}

// The brand's products

/** A product with its list read by the engine. */
export interface BrandProductRead {
  barcode: string;
  title: string;
  facts: ProductFacts;
  read: ReadMember;
}

/** A product as the engine reads it, as admin-review does (memberProduct in its brand-rules.ts). */
export function memberProduct(facts: ProductFacts): MemberProduct {
  const { product, ingredients } = facts;
  return {
    facts: {
      barcode: facts.barcode,
      market: facts.market,
      name: facts.name,
      brandName: facts.brand_name,
      brandOwner: facts.brand_owner,
      off: facts.off,
    },
    product: {
      barcode: facts.barcode,
      ...(product.product_line_id && { productLine: product.product_line_id }),
      ...(product.brand_id && { brand: product.brand_id }),
      ...(product.manufacturer_id && { manufacturer: product.manufacturer_id }),
    },
    list: ingredients ? { text: ingredients.text, fingerprint: ingredients.fingerprint } : null,
  };
}

export function readProducts(all: readonly ProductFacts[], kb: KnowledgeBase): BrandProductRead[] {
  return all.map((facts) => ({
    barcode: facts.barcode,
    title: productTitle(facts.product, facts.barcode),
    facts,
    read: readMember(memberProduct(facts), kb),
  }));
}

/** The brand's name as most of the products print it, to start its name with. */
export function printedName(products: readonly BrandProductRead[]): string {
  const counts = new Map<string, number>();
  for (const { facts } of products) {
    const brand = facts.product.brand?.trim();
    if (brand) counts.set(brand, (counts.get(brand) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
}

export interface BrandSpot extends Spot {
  /** How many of the brand's products have it there. */
  products: number;
}

/**
 * The spots a brand rule can be about: those on the lists of the products with the ticked names and
 * makers, the most common first.
 */
export function brandSpots(
  products: readonly BrandProductRead[],
  names: Pick<BrandRule, 'brandTexts' | 'brandOwners'>,
  kb: KnowledgeBase,
): BrandSpot[] {
  const spots = new Map<string, BrandSpot>();
  for (const { read } of products) {
    if (!brandTakesIn({ ...names, market: 'US', exceptions: [] }, read.facts).takenIn) continue;
    for (const spot of spotsOn(read.places, kb)) {
      const key = spotKey(spot);
      spots.set(key, { ...spot, products: (spots.get(key)?.products ?? 0) + 1 });
    }
  }
  return [...spots.values()].sort(
    (a, b) => b.products - a.products || a.name.localeCompare(b.name),
  );
}

export const spotKey = (spot: { ingredient: string; within: string | null }) =>
  `${spot.ingredient}/${spot.within ?? ''}`;

// What the brand rule makes of each product

/** One of the brand's products, as a brand rule would take it in, or why it wouldn't. */
export interface Judged {
  barcode: string;
  title: string;
  facts: ProductFacts;
  state: MemberCheck['state'];
  /** Why it can't be covered, or null when it can. */
  reason: string | null;
  /** The active rule that's in the way, or that covers it already. */
  ruleId: string | null;
  /** What its rule says, which the owner confirms. */
  statement: string;
  /** What its answers become, for the diets it changes (changesOf). */
  changes: string[];
  /** Active rules its rule would meet, in words. */
  related: string[];
  /** It could make a verdict less strict, so the owner confirms they opened the evidence. */
  needsOpened: boolean;
  /** What's on screen, for the function to compare (memberKey). Empty when it has none. */
  key: string;
  /** What the owner sees of this product, whatever the evidence's wording: what a tick is for. */
  shownAs: string;
}

export interface JudgeContext {
  /** Every active rule, by id, as the function loads them. */
  active: SourceRule[];
  /** Nothing is wrong with them: checked once here, not again for each product (checkApproval). */
  rulesValid: boolean;
  /** The ids of the brand rule's own active products. */
  members: ReadonlySet<string>;
  release: KnowledgeBaseRelease;
  today: string;
}

export function judgeContext(
  rules: readonly RuleRow[],
  brandRuleId: string | null,
  release: KnowledgeBaseRelease,
  today: string,
): JudgeContext {
  const active = rules.filter((r) => r.status === 'active');
  const sources = active.map(sourceRule).sort((a, b) => (a.id < b.id ? -1 : 1));
  return {
    active: sources,
    rulesValid: validateRules(sources, release.knowledgeBase).length === 0,
    members: new Set(
      active
        .filter((r) => brandRuleId !== null && r.brand_rule_id === brandRuleId)
        .map((r) => r.id),
    ),
    release,
    today,
  };
}

export function judgeProduct(
  product: BrandProductRead,
  { rule, evidence }: Stated,
  { active, rulesValid, members, release, today }: JudgeContext,
): Judged {
  const kb = release.knowledgeBase;
  const { barcode, title, facts, read } = product;
  const result = checkMember(rule, evidence, read, {
    rules: memberRules(active, rule, read),
    rulesValid,
    members,
    kb,
    release: release.version,
    today,
  });
  const check = 'check' in result ? result.check : null;
  const [said] = check?.rules ?? [];
  const changes = changesOf(check?.effects ?? [], kb);
  const related = said?.related.map((r) => r.text) ?? [];
  return {
    barcode,
    title,
    facts,
    state: result.state,
    reason: reasonOf(result),
    ruleId: 'ruleId' in result ? result.ruleId : null,
    statement: said?.statement ?? '',
    changes,
    related,
    needsOpened: check?.needsConfirmedEvidence ?? false,
    key: 'key' in result ? result.key : '',
    shownAs: contentHash(
      JSON.stringify([
        read.list?.fingerprint ?? null,
        result.state,
        said?.statement ?? null,
        said?.direction ?? null,
        related,
        check?.effects.map((e) => [e.diet, e.preset, e.before, e.after]) ?? [],
      ]),
    ),
  };
}

const VERDICTS = { yes: 'Yes', cant_confirm: 'Can’t confirm', no: 'No', incomplete: 'Incomplete' };

/**
 * The diet presets whose answer changes, those that change alike together: "Vegetarian and Jain
 * (Standard): Yes (was Can’t confirm)".
 */
export function changesOf(effects: readonly RuleEffect[], kb: KnowledgeBase): string[] {
  const alike = new Map<string, string[]>();
  for (const e of effects) {
    if (e.after === e.before) continue;
    const change = `${VERDICTS[e.after]} (was ${VERDICTS[e.before]})`;
    alike.set(change, [...(alike.get(change) ?? []), presetName(e.diet, e.preset, kb)]);
  }
  return [...alike].map(([change, presets]) => `${joinAnd(presets)}: ${change}`);
}

/** Why the brand's name alone doesn't make a product one of the brand rule's. */
export const NOT_TAKEN_IN: Record<NotTakenIn, string> = {
  market: 'It’s sold in another market.',
  store_barcode: 'Its barcode is one stores use for their own goods.',
  brand: 'Its brand isn’t one of the names you ticked.',
  maker: 'Its maker isn’t one you ticked.',
  exception: 'It’s an exception.',
};

function reasonOf(result: MemberCheck): string | null {
  switch (result.state) {
    case 'ready':
      return null;
    case 'member':
      return 'This brand rule covers it already.';
    case 'has_rule':
      return 'It has a rule for this already.';
    case 'no_list':
      return 'We don’t have its ingredient list.';
    case 'not_at_spot':
      return 'It doesn’t have the ingredient there.';
    case 'refused':
      return result.problems.join(' ');
    case 'not_taken_in':
      return NOT_TAKEN_IN[result.why];
  }
}

/** Those it can cover, whose answers change first, then by name. */
export function readyOnes(judged: readonly Judged[]): Judged[] {
  return judged
    .filter((j) => j.state === 'ready')
    .sort(
      (a, b) =>
        Number(b.changes.length > 0) - Number(a.changes.length > 0) ||
        a.title.localeCompare(b.title) ||
        (a.barcode < b.barcode ? -1 : 1),
    );
}

/** Those it can't, together by why, the most first. */
export function notCovered(judged: readonly Judged[]): { reason: string; of: Judged[] }[] {
  const by = new Map<string, Judged[]>();
  for (const j of judged) {
    if (j.reason !== null) by.set(j.reason, [...(by.get(j.reason) ?? []), j]);
  }
  return [...by]
    .map(([reason, of]) => ({
      reason,
      of: of.sort((a, b) => a.title.localeCompare(b.title) || (a.barcode < b.barcode ? -1 : 1)),
    }))
    .sort((a, b) => b.of.length - a.of.length || a.reason.localeCompare(b.reason));
}

/** A statement in two: what it says, and where it says it's on this product's list. */
export function splitStatement(statement: string): { says: string; where: string } {
  const at = statement.lastIndexOf(' On the list: ');
  return at < 0
    ? { says: statement, where: '' }
    : { says: statement.slice(0, at), where: statement.slice(at + 1) };
}

// Looking and ticking

/**
 * What the owner ticked, or has had on screen, by barcode, each as it was then (shownAs). It counts
 * only while the product is still the same, so one whose list or answers change has to be looked at
 * again, and fixing a typo in the evidence doesn't untick the rest.
 */
export type Marks = ReadonlyMap<string, string>;

export const isMarked = (marks: Marks, j: Judged) =>
  j.state === 'ready' && marks.get(j.barcode) === j.shownAs;

export function marked(marks: Marks, these: readonly Judged[], on: boolean): Marks {
  const next = new Map(marks);
  for (const j of these) {
    if (on && j.state === 'ready') next.set(j.barcode, j.shownAs);
    else next.delete(j.barcode);
  }
  return next;
}

/** A run that stopped left drafts: those that are still as they were confirmed. */
export function marksFromDrafts(
  drafts: readonly { barcode: string; key: string }[],
  ready: readonly Judged[],
): Marks {
  const keys = new Map(drafts.map((d) => [d.barcode, d.key]));
  return marked(
    new Map(),
    ready.filter((j) => keys.get(j.barcode) === j.key),
    true,
  );
}

/** Those whose name, size or barcode has every word typed. */
export function withWords<T extends Pick<Judged, 'title' | 'facts' | 'barcode'>>(
  all: readonly T[],
  typed: string,
): T[] {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  return all.filter((j) => {
    const text = `${j.title} ${j.facts.product.size ?? ''} ${j.barcode}`.toLowerCase();
    return words.every((w) => text.includes(w.replace(/^0+(?=\d{6})/, '')));
  });
}

export const PAGE_SIZE = 50;

export function pageOf<T>(
  all: readonly T[],
  page: number,
): { items: T[]; page: number; of: number } {
  const of = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
  const at = Math.min(Math.max(0, page), of - 1);
  return { items: all.slice(at * PAGE_SIZE, (at + 1) * PAGE_SIZE), page: at, of };
}
