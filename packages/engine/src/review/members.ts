/**
 * A brand rule's products (build plan step 5.6b; docs/architecture.md, "Brand rules with a list of
 * products"): whether a brand rule can take a product in as a member, checked against the product's
 * own list with the brand rule's evidence, as "Use it for more products" checks one with a rule's.
 * The admin page runs it to show the owner each product, and admin-review runs it again, with its
 * own copy of everything, before the product is stored.
 *
 * Pure, like the rest of the engine.
 */
import type { KnowledgeBase } from '../knowledge-base/types.ts';
import { matchLabel, type MatchedIngredient, type MatchedLabel } from '../matcher/match-label.ts';
import { parseLabel } from '../parser/parse-label.ts';
import {
  BRAND_RULE_EVIDENCE_KINDS,
  brandTakesIn,
  type BrandProduct,
  type BrandRule,
  type BrandRuleException,
  type NotTakenIn,
} from '../rules/brand.ts';
import { contentHash } from '../rules/fingerprint.ts';
import { isDate, type Product, type SourceRule } from '../rules/rules.ts';
import {
  checkApproval,
  isWebLink,
  type ApprovalCheck,
  type ApprovalEvidence,
  type ApprovalRule,
} from './approval.ts';
import { labelPlaces, placesReached, type LabelPlace } from './places.ts';

/** The brand rule's evidence as the owner wrote it: what it is, its date, and its link and note. */
export interface BrandEvidence {
  kind: BrandRule['evidence']['kind'];
  /** YYYY-MM-DD. */
  date: string;
  link: string | null;
  note: string | null;
}

/** A product as our sources describe it, with what the engine judges it by. */
export interface MemberProduct {
  /** Its names, brands and maker, as brandTakesIn reads them. */
  facts: BrandProduct;
  /** What the engine's rules cover it by. */
  product: Product;
  /** Its current list, or null when we have none. */
  list: { text: string; fingerprint: string } | null;
}

/** A product with its list read by the engine. */
export interface ReadMember extends MemberProduct {
  label: MatchedLabel | null;
  places: LabelPlace[];
  /** The ingredients on its list, sorted, for loading the active rules about them. */
  ingredients: string[];
}

/**
 * What a brand rule would do with a product:
 * - `ready`: it can be a member, and `check` says what its rule says and what it changes.
 * - `member`: it's one already (`ruleId`).
 * - `has_rule`: another active rule is for the same spot (`ruleId`): a product rule written by hand,
 *   or another brand rule's member. Only one can be active.
 * - `not_taken_in`: the brand rule doesn't take it in (brandTakesIn's `why`).
 * - `no_list`: we don't have its ingredient list.
 * - `not_at_spot`: its list has no ingredient at the brand rule's spot.
 * - `refused`: the engine won't approve it there, and `problems` say why.
 */
export type MemberCheck =
  | { state: 'ready'; check: ApprovalCheck; key: string }
  | { state: 'member' | 'has_rule'; ruleId: string }
  | { state: 'not_taken_in'; why: NotTakenIn; exception?: BrandRuleException }
  | { state: 'no_list' }
  | { state: 'not_at_spot' }
  | { state: 'refused'; check: ApprovalCheck; key: string; problems: string[] };

export interface MemberContext {
  /** The active rules for the ingredients on the product's list, whatever their scope. */
  rules: readonly SourceRule[];
  /** They're some or all of a set that validateRules found nothing wrong with (ApprovalContext). */
  rulesValid?: boolean;
  /** The ids of the brand rule's own active members. */
  members: ReadonlySet<string>;
  kb: KnowledgeBase;
  /** The release the ingredient database comes from: its version. */
  release: string;
  /** Today, as YYYY-MM-DD. */
  today: string;
}

/**
 * The active rules to check a product with: those for the ingredients on its list, as the approval
 * check takes them, and its own rules for the brand rule's ingredient, even where its list no longer
 * has it, so a member or a rule written by hand at the spot is found rather than missing.
 * checkMember then picks the one at exactly the brand rule's spot.
 */
export function memberRules(
  active: readonly SourceRule[],
  rule: Pick<BrandRule, 'ingredient'>,
  product: Pick<ReadMember, 'product' | 'ingredients'>,
): SourceRule[] {
  const on = new Set(product.ingredients);
  return active.filter(
    (r) =>
      on.has(r.ingredient) ||
      (r.scope === 'product' &&
        r.scopeId === product.product.barcode &&
        r.ingredient === rule.ingredient),
  );
}

/** Reads a product's list with the ingredient database. */
export function readMember(product: MemberProduct, kb: KnowledgeBase): ReadMember {
  // A blank list is none: there's nothing on it to judge.
  if (product.list === null || product.list.text.trim() === '') {
    return { ...product, list: null, label: null, places: [], ingredients: [] };
  }
  const label = matchLabel(parseLabel(product.list.text), kb);
  return {
    ...product,
    label,
    places: labelPlaces(label, kb),
    ingredients: ingredientsOn(label),
  };
}

/**
 * Whether a brand rule can take a product in as a member, in this order: whether brandTakesIn takes
 * it in, whether we have its list, whether a rule is already active for the spot, whether the
 * ingredient is at the spot on its list, and then the approval check on its own list, with the brand
 * rule's evidence as evidence the owner found (`checkApproval`).
 */
export function checkMember(
  rule: BrandRule,
  evidence: BrandEvidence,
  product: ReadMember,
  context: MemberContext,
): MemberCheck {
  const taken = brandTakesIn(rule, product.facts);
  if (!taken.takenIn) {
    return {
      state: 'not_taken_in',
      why: taken.why,
      ...(taken.exception && { exception: taken.exception }),
    };
  }
  const { list, label } = product;
  if (list === null || label === null) return { state: 'no_list' };

  const market = product.product.market ?? 'US';
  const spot = context.rules.find(
    (r) =>
      r.scope === 'product' &&
      r.scopeId === product.product.barcode &&
      r.market === market &&
      r.ingredient === rule.ingredient &&
      r.within === rule.within,
  );
  if (spot) {
    return { state: context.members.has(spot.id) ? 'member' : 'has_rule', ruleId: spot.id };
  }
  if (placesReached(product.places, rule.ingredient, rule.within).length === 0) {
    return { state: 'not_at_spot' };
  }

  const check = checkApproval([memberSays(rule)], approvalEvidence(evidence), {
    product: product.product,
    list,
    label,
    places: product.places,
    rules: context.rules,
    rulesValid: context.rulesValid,
    kb: context.kb,
    today: context.today,
    listChanged: false,
    existing: null,
  });
  const key = memberKey(check, list, context.release, evidence, product.product.barcode);
  return check.problems.length > 0
    ? { state: 'refused', check, key, problems: check.problems }
    : { state: 'ready', check, key };
}

/**
 * A member checked again against its product's changed list, with the brand rule's own evidence
 * (decided on 2026-12-14): the maker's statement is about all of the brand's products, so it covers
 * a new recipe as it covers a new product. A product rule checked again still needs new evidence.
 * Only while the brand rule still takes the product in: one it wouldn't take in now is kept or
 * retired, not checked again.
 */
export function recheckMember(
  rule: BrandRule,
  evidence: BrandEvidence,
  member: SourceRule,
  product: ReadMember,
  context: Omit<MemberContext, 'members'>,
): Extract<MemberCheck, { state: 'ready' | 'refused' | 'not_taken_in' | 'no_list' }> {
  const taken = brandTakesIn(rule, product.facts);
  if (!taken.takenIn) {
    return {
      state: 'not_taken_in',
      why: taken.why,
      ...(taken.exception && { exception: taken.exception }),
    };
  }
  const { list, label } = product;
  if (list === null || label === null) return { state: 'no_list' };
  const check = checkApproval([memberSays(rule)], approvalEvidence(evidence), {
    product: product.product,
    list,
    label,
    places: product.places,
    rules: context.rules,
    rulesValid: context.rulesValid,
    kb: context.kb,
    today: context.today,
    listChanged: true,
    existing: member,
  });
  const key = memberKey(check, list, context.release, evidence, product.product.barcode);
  return check.problems.length > 0
    ? { state: 'refused', check, key, problems: check.problems }
    : { state: 'ready', check, key };
}

/** What a brand rule says of each of its products, as the rule to approve for one. */
function memberSays(rule: BrandRule): ApprovalRule {
  return {
    ingredient: rule.ingredient,
    within: rule.within ?? null,
    comesFrom: rule.comesFrom,
    ...(rule.usesAll && { usesAll: rule.usesAll }),
  };
}

/**
 * What the owner was looking at for one product, as a short hash: its list, the release, the
 * evidence, what its rule says, which way it goes and the rules it meets, and what it changes. The
 * function works it out again and refuses the product when it isn't the same any more. Hashed, so a
 * batch of products fits in one request.
 */
export function memberKey(
  check: ApprovalCheck,
  list: { fingerprint: string },
  release: string,
  evidence: BrandEvidence,
  barcode: string,
): string {
  return contentHash(
    JSON.stringify([
      list.fingerprint,
      release,
      [evidence.kind, evidence.date, evidence.link, evidence.note],
      check.rules.map((r) => [r.rule, r.statement, r.direction, r.related.map((o) => o.ruleId)]),
      check.effects.map((e) => [e.diet, e.preset, e.before, e.after]),
      barcode,
    ]),
  );
}

/**
 * The products the owner confirmed, as a short key: how many, and a hash of each one's barcode and
 * memberKey, in barcode order. Sent when their drafts are all made active, so exactly those are, each
 * as the owner saw it.
 */
export function draftsKey(drafts: readonly { barcode: string; key: string }[]): string {
  const sorted = drafts.map((d) => `${d.barcode}:${d.key}`).sort();
  return `${sorted.length}:${contentHash(sorted.join(','))}`;
}

/**
 * What's wrong with a brand rule's evidence, in words the page can show: only a maker's statement
 * or a certification, dated and not in the future, with a link or a note (or both).
 */
export function brandEvidenceProblems(evidence: BrandEvidence, today: string): string[] {
  const problems: string[] = [];
  if (!BRAND_RULE_EVIDENCE_KINDS.includes(evidence.kind)) {
    problems.push('Only a maker’s statement or a certification can make a brand rule.');
  }
  if (!isDate(evidence.date)) problems.push('Give the date of the evidence.');
  else if (evidence.date > today) problems.push('The evidence’s date is in the future.');
  const link = evidence.link?.trim() ?? '';
  const note = evidence.note?.trim() ?? '';
  if (link === '' && note === '') {
    problems.push('Add the maker’s statement or the certification: a link or a note.');
  }
  if (link !== '' && !isWebLink(link)) problems.push('That link isn’t a web address.');
  if (note.length > MAX_NOTE) problems.push(`Keep the note to ${MAX_NOTE} characters.`);
  return problems;
}

const MAX_NOTE = 2000;

/** The brand rule's evidence, as checkApproval takes evidence the owner found. */
function approvalEvidence(evidence: BrandEvidence): ApprovalEvidence {
  return {
    kind: evidence.kind,
    date: evidence.date,
    photo: false,
    link: false,
    note: false,
    own: { link: evidence.link ?? '', note: evidence.note ?? '' },
  };
}

function ingredientsOn(label: MatchedLabel): string[] {
  const ids = new Set<string>();
  const walk = (node: MatchedIngredient) => {
    for (const match of node.matches) ids.add(match.ingredientId);
    node.children.forEach(walk);
  };
  label.ingredients.forEach(walk);
  return [...ids].sort();
}
