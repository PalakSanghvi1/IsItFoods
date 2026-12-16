/**
 * Using one rule's evidence for more of the brand's products: which have the ingredient, what the
 * same rule would do for each, and why some can't have it. Each is checked against its own list, as
 * a rule written by hand is. Plain and tested.
 */
import {
  approvalKey,
  checkApproval,
  placesReached,
  type ApprovalCheck,
  type ApprovalRule,
  type KnowledgeBaseRelease,
} from '@isitfoods/engine';
import type { Lookup, RuleRow } from '../api/types.ts';
import { productTitle } from './queue.ts';
import { approvalContext, presetName, readProduct } from './review.ts';

/** The rule's evidence, to say again for another product. */
export interface ReusedEvidence {
  kind: RuleRow['evidence_kind'];
  date: string;
  own: { link: string; note: string };
}

/**
 * The evidence of a rule that can be used for more products, or why it can't: what's printed on one
 * package is about that package, a shopper's photo stays with their suggestion, and after the rule's
 * own list has changed, its evidence may be about the old recipe.
 */
export function reusableEvidence(rule: RuleRow): ReusedEvidence | string {
  if (rule.status !== 'active' || rule.scope !== 'product') return 'Only an active product’s rule.';
  if (rule.labels.some((l) => l.current_fingerprint !== l.fingerprint)) {
    return 'Its own product’s list has changed. Check it again first.';
  }
  if (rule.evidence_kind === 'label_qualifier') {
    return 'It rests on wording printed on this one package.';
  }
  if (rule.evidence_kind === 'community_report') return 'It rests on a shopper’s word.';
  const [link, note] = [rule.evidence?.link ?? '', rule.evidence?.note ?? ''].map((t) => t.trim());
  if (link === '' && note === '') return 'Its evidence has no link or note to use again.';
  return { kind: rule.evidence_kind, date: rule.evidence_date, own: { link: link!, note: note! } };
}

export interface Candidate {
  barcode: string;
  title: string;
  lookup: Lookup;
  /** `refused`: the engine wouldn't take it, and `reason` says why. */
  state: 'ready' | 'has_rule' | 'refused';
  reason: string | null;
  /** What its answer becomes, "Vegan: Yes", for each diet it changes. */
  changes: string[];
  check: ApprovalCheck;
  /** What the owner is looking at, for the function to compare (approvalKey). */
  key: string;
}

const VERDICTS = { yes: 'Yes', cant_confirm: 'Can’t confirm', no: 'No', incomplete: 'Incomplete' };

/** The brand's other products that have the rule's ingredient, those it would change first. */
export function candidates(
  rule: RuleRow,
  evidence: ReusedEvidence,
  lookups: readonly Lookup[],
  rules: readonly RuleRow[],
  release: KnowledgeBaseRelease,
  today: string,
): Candidate[] {
  const kb = release.knowledgeBase;
  const same: ApprovalRule = {
    ingredient: rule.ingredient_id,
    within: rule.within_ingredient_id,
    comesFrom: rule.comes_from,
    ...(rule.uses_all && { usesAll: true }),
  };
  const said = { ...evidence, photo: false, link: false, note: false };
  const found: Candidate[] = [];
  for (const lookup of lookups) {
    const { barcode } = lookup;
    if (barcode === rule.scope_id) continue;
    const product = readProduct(lookup, rules, kb);
    if (!product) continue;
    if (placesReached(product.places, same.ingredient, same.within ?? undefined).length === 0) {
      continue;
    }
    const check = checkApproval(
      [same],
      said,
      approvalContext(product, kb, today, { listChanged: false, existing: null }),
    );
    const taken = rules.some(
      (r) =>
        r.status === 'active' &&
        r.scope === 'product' &&
        r.scope_id === barcode &&
        r.ingredient_id === rule.ingredient_id &&
        r.within_ingredient_id === rule.within_ingredient_id,
    );
    found.push({
      barcode,
      title: productTitle(lookup.product, barcode),
      lookup,
      state: taken ? 'has_rule' : check.problems.length > 0 ? 'refused' : 'ready',
      reason: taken ? 'It has a rule for this already.' : (check.problems[0] ?? null),
      changes: check.effects
        .filter((e) => e.after !== e.before)
        .map((e) => `${presetName(e.diet, e.preset, kb)}: ${VERDICTS[e.after]}`),
      check,
      key: approvalKey(check, product.list, release.version, said, null, barcode),
    });
  }
  const order = { ready: 0, has_rule: 1, refused: 2 };
  return found.sort(
    (a, b) =>
      order[a.state] - order[b.state] ||
      Number(b.changes.length > 0) - Number(a.changes.length > 0) ||
      a.title.localeCompare(b.title) ||
      (a.barcode < b.barcode ? -1 : 1),
  );
}

/** Those whose name, size or barcode has every word typed. */
export function matching<T extends Candidate>(all: readonly T[], typed: string): T[] {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  return all.filter((c) => {
    const text = `${c.title} ${c.lookup.product?.size ?? ''} ${c.barcode}`.toLowerCase();
    return words.every((w) => text.includes(w.replace(/^0+(?=\d{6})/, '')));
  });
}

/** What the owner confirms: each different statement, with the products it's about. */
export function statements<T extends Candidate>(chosen: readonly T[]): { text: string; of: T[] }[] {
  const said = new Map<string, T[]>();
  for (const c of chosen) {
    const text = c.check.rules.map((r) => r.statement).join(' ');
    said.set(text, [...(said.get(text) ?? []), c]);
  }
  return [...said]
    .map(([text, of]) => ({ text, of }))
    .sort((a, b) => b.of.length - a.of.length || a.text.localeCompare(b.text));
}

/** The selection as it is, so a tick for one doesn't count for another. */
export function selectionKey(chosen: readonly Candidate[]): string {
  return JSON.stringify(chosen.map((c) => [c.barcode, c.key]));
}
