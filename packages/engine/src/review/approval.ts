/**
 * What the owner is about to approve, checked by the rules engine (build plan step 5.4). The admin
 * page runs this to show what a rule says, where it reaches and what it changes, and the
 * admin-review Edge Function runs it again, with its own copy of everything, before the rule is
 * stored. Whether the evidence really says it is the owner's to judge (no AI's reading counts
 * here), so each rule is put in one sentence, which the owner confirms word for word.
 *
 * Also for a rule that has to be checked again because a product's list changed, with the same checks
 * against the new list and new evidence, and for one the owner writes without a suggestion, on
 * evidence of their own.
 *
 * Pure, like the rest of the engine.
 */
import { judgeLabel } from '../judge/judge-label.ts';
import { claimDirection, overallDirection, type Direction } from '../judge/sources.ts';
import type { KnowledgeBase } from '../knowledge-base/types.ts';
import type { MatchedLabel } from '../matcher/match-label.ts';
import {
  coversProduct,
  EVIDENCE_KINDS,
  rulesForProduct,
  usesAllProblems,
  validateRules,
  type EvidenceKind,
  type Product,
  type SourceRule,
} from '../rules/rules.ts';
import { ruleImpact, sameSet, sameSpot, type RelationKind, type RuleEffect } from './effects.ts';
import { placesReached, type LabelPlace } from './places.ts';
import * as say from './text.ts';

/** A rule for one product: this ingredient (inside `within`, or anywhere) comes from only these. */
export interface ApprovalRule {
  ingredient: string;
  within: string | null;
  comesFrom: string[];
  /** The maker uses every one of them, and doesn't say which is in this product (`SourceRule`). */
  usesAll?: true;
}

/** What the rules rest on. */
export interface ApprovalEvidence {
  kind: EvidenceKind | null;
  /** YYYY-MM-DD, or "" when it isn't filled in yet. */
  date: string;
  /** What the shopper sent. */
  photo: boolean;
  link: boolean;
  note: boolean;
  /** What the owner found themselves, which counts instead. */
  own: { link: string; note: string } | null;
}

export interface ApprovalContext {
  product: Product;
  /** The product's current list. */
  list: { text: string; fingerprint: string };
  label: MatchedLabel;
  /** Every place on it (labelPlaces). */
  places: LabelPlace[];
  /** The active rules for the ingredients on the list, whatever their scope, by id. */
  rules: readonly SourceRule[];
  /**
   * `rules` are some or all of a set that validateRules found nothing wrong with, with this `kb`. Any
   * part of such a set has nothing wrong with it either, so only those that can meet the new rules
   * are looked at again, and the answer is the same. For a caller with many products and thousands of
   * rules, which checks the rules once for them all. Left out or false, every rule is checked here,
   * and what's wrong with any of them is a problem.
   */
  rulesValid?: boolean;
  kb: KnowledgeBase;
  /** Today, as YYYY-MM-DD. */
  today: string;
  /** The list the shopper was shown isn't the product's any more. */
  listChanged: boolean;
  /** The active rule that's being checked again, or null when approving new ones. */
  existing: SourceRule | null;
}

export interface CheckedRule {
  rule: ApprovalRule;
  /** What the rule says, in a few words the owner confirms. */
  statement: string;
  direction: Direction;
  saferFor: string[];
  stricterFor: string[];
  /** Active rules it would meet, in words. */
  related: { kind: RelationKind; ruleId: string; text: string }[];
}

export interface ApprovalCheck {
  /** Why it can't be approved, in words the page can show. Empty when it can. */
  problems: string[];
  rules: CheckedRule[];
  /** Each diet preset's verdict for the product, without these rules and with all of them. */
  effects: RuleEffect[];
  /** A verdict could get less strict, so the owner confirms that they opened the evidence. */
  needsConfirmedEvidence: boolean;
}

const MAX_RULES = 10;
const MAX_OWN = 2000;

const NOT_ENOUGH =
  'It could make a verdict less strict, so it needs more than a shopper’s word: a photo, a link, ' +
  'or something you found, from the maker, a certification or the label.';

export function checkApproval(
  proposed: readonly ApprovalRule[],
  evidence: ApprovalEvidence,
  context: ApprovalContext,
): ApprovalCheck {
  const { product, label, places, kb, existing, list } = context;
  const names = say.namesFrom(kb);
  const problems: string[] = [];
  const active = existing ? context.rules.filter((r) => r.id !== existing.id) : context.rules;
  if (proposed.length === 0) problems.push('There’s no rule to approve.');
  if (proposed.length > MAX_RULES) problems.push(`Approve at most ${MAX_RULES} rules at once.`);
  if (list.text.trim() === '') problems.push('We don’t have this product’s ingredient list.');
  // Its evidence is about more than this product, and checking it again replaces the evidence.
  if (existing && existing.scope !== 'product') {
    problems.push(
      'Only a rule for one product can be checked again here. Retire this one instead.',
    );
  }

  const candidates = proposed.map((rule, i) => asSourceRule(rule, i, evidence, context));
  // The active rules the new ones can meet. A brand rule can have thousands of others, each for another
  // product: once they're known to be valid, all they say about this one is in `sameIngredient`.
  const nearby = context.rulesValid
    ? active.filter(
        (r) => coversProduct(r, product) || candidates.some((c) => c.id === r.id || sameSpot(c, r)),
      )
    : active;
  const entries = new Map(kb.ingredients.map((i) => [i.id, i]));
  const checked: CheckedRule[] = [];

  proposed.forEach((rule, i) => {
    const candidate = candidates[i]!;
    const entry = entries.get(rule.ingredient);
    if (!entry || (rule.within !== null && !entries.has(rule.within))) {
      problems.push('A rule names an ingredient that isn’t in our database.');
      return;
    }
    const spot = say.spot(rule, names);
    const offered = entry.mayComeFrom ?? [];
    const sources = offered.filter((c) => rule.comesFrom.includes(c));
    if (sources.length === 0 || !sameSet(sources, rule.comesFrom)) {
      problems.push(`Pick where the ${spot} can come from, from the places our database lists.`);
      return;
    }
    if (rule.usesAll) {
      problems.push(...usesAllProblems(sources, evidence.kind));
    } else if (sameSet(sources, offered)) {
      problems.push(`That’s every place the ${spot} can come from, so the rule would say nothing.`);
    }
    const reached = placesReached(places, rule.ingredient, rule.within ?? undefined);
    if (reached.length === 0) problems.push(`There’s no ${spot} on this product’s list.`);

    const others = [...nearby, ...candidates.filter((c) => c !== candidate)];
    const impact = ruleImpact(candidate, others, product, label, list.fingerprint, kb);
    if (impact.labelDisagrees) problems.push(say.labelDisagrees(candidate, names));
    if (others.some((o) => sameSpot(o, candidate))) {
      problems.push(`There’s already an active rule for the ${spot}. Retire it first.`);
    }

    const said = { comesFrom: sources, ...(rule.usesAll && { usesAll: rule.usesAll }) };
    const sameIngredient = active.filter((r) => r.ingredient === rule.ingredient);
    const direction = claimDirection(entry, said, kb.diets, sameIngredient);
    const overall = overallDirection(direction);
    // Checking a rule again keeps what it says.
    if (overall === 'no_change' && existing === null) {
      problems.push(
        `Where the ${spot} comes from changes no verdict here, so there’s nothing to approve.`,
      );
    }
    const several = entry.mixture === true || entry.composite === true;
    checked.push({
      rule: { ingredient: rule.ingredient, within: rule.within, ...said },
      statement: say.ruleStatement(
        rule,
        said,
        offered.filter((c) => !sources.includes(c)),
        reached,
        {
          several,
          contained: several && sources.every((c) => kb.diets.every((d) => d.excluded.includes(c))),
        },
        names,
      ),
      direction: overall,
      saferFor: direction.safer,
      stricterFor: direction.stricter,
      related: impact.related
        .filter(({ rule: other }) => nearby.includes(other))
        .map(({ kind, rule: other }) => ({
          kind,
          ruleId: other.id,
          text: say.relation(kind, other, names),
        })),
    });
  });

  const judged = problems.length === 0;
  if (judged) {
    for (const problem of validateRules([...nearby, ...candidates], kb)) {
      problems.push(`The rules don’t fit together: ${problem}.`);
    }
  }

  const needsConfirmedEvidence = checked.some(
    (r) => r.direction === 'safer' || r.direction === 'mixed',
  );
  problems.push(...evidenceProblems(evidence, needsConfirmedEvidence, context));

  return {
    problems: [...new Set(problems)],
    rules: checked,
    effects: judged ? effectsOf(nearby, candidates, context) : [],
    needsConfirmedEvidence,
  };
}

/** The shopper's evidence, as it was on screen. */
export interface ShopperEvidence {
  id: string | null;
  file_path: string | null;
  link: string | null;
  note: string | null;
}

/**
 * What the owner was looking at, as text: what they confirm, on what evidence, what it would do, and
 * what it was judged with. The function works it out again and refuses when it isn't the same any
 * more. `barcode` is for a rule without a suggestion, where nothing else says which product it's for:
 * two can have the same list.
 */
export function approvalKey(
  check: ApprovalCheck,
  list: { fingerprint: string },
  release: string,
  { kind, date, own }: Pick<ApprovalEvidence, 'kind' | 'date' | 'own'>,
  theirs: ShopperEvidence | null,
  barcode: string | null = null,
): string {
  return JSON.stringify([
    list.fingerprint,
    release,
    [kind, date, own && [own.link, own.note]],
    theirs && [theirs.id, theirs.file_path, theirs.link, theirs.note],
    check.rules.map((r) => [r.rule, r.statement, r.direction, r.related.map((o) => o.ruleId)]),
    check.effects.map((e) => [e.diet, e.preset, e.before, e.after]),
    ...(barcode === null ? [] : [barcode]),
  ]);
}

function evidenceProblems(
  evidence: ApprovalEvidence,
  safer: boolean,
  { today, listChanged, existing }: ApprovalContext,
): string[] {
  const problems: string[] = [];
  const { kind, date, own } = evidence;
  if (kind === null || !EVIDENCE_KINDS.includes(kind)) problems.push('Say what the evidence is.');
  if (!say.isDate(date)) problems.push('Say the date of the evidence.');
  else if (date > today) problems.push('The evidence’s date is in the future.');

  if (own !== null) {
    const link = own.link.trim();
    const note = own.note.trim();
    if (link === '' && note === '') problems.push('Add a link or a note about what you found.');
    if (link !== '' && !isWebLink(link)) problems.push('That link isn’t a web address.');
    if (note.length > MAX_OWN) problems.push(`Keep the note to ${MAX_OWN} characters.`);
    if (safer && kind === 'community_report') problems.push(NOT_ENOUGH);
  } else if (existing !== null) {
    problems.push(
      'The rule’s evidence is about the old list. Add what you found about the new one.',
    );
  } else if (listChanged) {
    problems.push(
      'The list has changed since this was sent, so the shopper’s evidence is about the old one. ' +
        'Add what you found about the new one.',
    );
  } else if (!evidence.photo && !evidence.link && !evidence.note) {
    problems.push('No evidence was sent. Add what you found.');
  } else if (safer && ((!evidence.photo && !evidence.link) || kind === 'community_report')) {
    problems.push(NOT_ENOUGH);
  }
  return problems;
}

/** The rule as the engine judges with it. Its evidence's own problems are said apart, in words. */
function asSourceRule(
  rule: ApprovalRule,
  i: number,
  evidence: ApprovalEvidence,
  { product, list, existing, today }: ApprovalContext,
): SourceRule {
  return {
    id: existing?.id ?? `new-${i + 1}`,
    scope: existing?.scope ?? 'product',
    scopeId: existing?.scopeId ?? product.barcode,
    market: existing?.market ?? product.market ?? 'US',
    ingredient: rule.ingredient,
    ...(rule.within !== null && { within: rule.within }),
    comesFrom: rule.comesFrom,
    ...(rule.usesAll && { usesAll: rule.usesAll }),
    verifiedLabels: [
      ...(existing?.verifiedLabels.filter((l) => l.product !== product.barcode) ?? []),
      { product: product.barcode, fingerprint: list.fingerprint },
    ],
    evidence: {
      kind: evidence.kind ?? 'community_report',
      date: say.isDate(evidence.date) ? evidence.date : today,
    },
  };
}

/** The product's verdicts with the active rules, and with these too (instead of `existing`). */
function effectsOf(
  active: readonly SourceRule[],
  candidates: readonly SourceRule[],
  { product, list, label, kb, existing }: ApprovalContext,
): RuleEffect[] {
  const now = existing ? [...active, existing] : active;
  const before = rulesForProduct(now, product, list.fingerprint);
  const after = rulesForProduct([...active, ...candidates], product, list.fingerprint);
  return kb.diets.flatMap((diet) =>
    diet.presets.map((preset) => ({
      diet: diet.id,
      preset,
      before: judgeLabel(label, { diet: diet.id, preset }, before, kb).verdict,
      after: judgeLabel(label, { diet: diet.id, preset }, after, kb).verdict,
    })),
  );
}

/** An http or https address with a host name, as the database takes it. */
export function isWebLink(link: string): boolean {
  return link.length <= MAX_OWN && /^https?:\/\/[^\s/?#]+\.\S*$/i.test(link);
}
