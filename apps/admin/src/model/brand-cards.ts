/**
 * The cards of the brand rules: how many products each covers, how many have a changed list or could
 * join, its products one by one, and what retiring one or adding an exception does. The engine works
 * out every answer. Plain and tested.
 */
import {
  brandTakesIn,
  isException,
  judgeLabel,
  recheckMember,
  rulesForProduct,
  type KnowledgeBase,
  type KnowledgeBaseRelease,
  type RuleEffect,
  type SourceRule,
} from '@isitfoods/engine';
import type {
  AddedBy,
  BrandRuleMember,
  BrandRuleRow,
  ProductFacts,
  RuleRow,
  SentException,
} from '../api/types.ts';
import {
  asException,
  changesOf,
  judgeContext,
  memberProduct,
  NOT_TAKEN_IN,
  readProducts,
  storedRule,
  type BrandProductRead,
  type JudgeContext,
} from './brand-rule.ts';
import { sourceRule } from './review.ts';

export interface Counts {
  /** Its active products, those whose list changed too. */
  members: number;
  /** Those that count now: checked against the list they have. */
  covered: number;
  /** Of those covered, how many joined without a click (step 5.6g). */
  automatic: number;
  /** Members whose list isn't the one they were checked against, so they don't count now. */
  changed: number;
  /** Stored by a run that stopped, and not approved. */
  drafts: number;
  retired: number;
}

export function countsOf(brandRuleId: string, rules: readonly RuleRow[]): Counts {
  const its = rules.filter((r) => r.brand_rule_id === brandRuleId);
  const active = its.filter((r) => r.status === 'active');
  const covered = active.filter((r) => !listChanged(r));
  return {
    members: active.length,
    covered: covered.length,
    automatic: covered.filter((r) => r.added_by === 'automatic').length,
    changed: active.length - covered.length,
    drafts: its.filter((r) => r.status === 'draft').length,
    retired: its.filter((r) => r.status === 'retired').length,
  };
}

export const listChanged = (row: RuleRow) =>
  row.labels.some((l) => l.current_fingerprint !== l.fingerprint);

/** "187 products (3 covered automatically)", for a card. */
export function coveredLine({ covered, automatic }: Counts): string {
  const products = covered === 1 ? '1 product' : `${covered} products`;
  return automatic === 0 ? products : `${products} (${automatic} covered automatically)`;
}

/**
 * What the count of products a brand rule could still cover rests on: the count is made again when
 * this changes, and not each time the page loads.
 */
export function waitingKey(
  brand: BrandRuleRow,
  rules: readonly RuleRow[],
  /** Of the ingredient database it's judged with. Publishing rules alone doesn't change it. */
  kbVersion: string,
): string {
  return JSON.stringify([
    kbVersion,
    brand.brand_texts,
    brand.brand_owners,
    brand.exceptions.map((x) => x.barcode ?? x.words),
    rules
      .filter((r) => r.status === 'active' && r.ingredient_id === brand.ingredient_id)
      .map((r) => r.id)
      .sort(),
  ]);
}

/** The product rules with a card of their own: a brand rule's products are on its card. */
export function productRules(rules: readonly RuleRow[]): RuleRow[] {
  return rules.filter((r) => (r.brand_rule_id ?? null) === null);
}

// One brand rule's products

/** One of its products, with its list read by the engine. */
export type ReadMemberRow = BrandRuleMember & { product: BrandProductRead };

export function readMemberRow(row: BrandRuleMember, kb: KnowledgeBase): ReadMemberRow {
  return { ...row, product: readProducts([row.facts], kb)[0]! };
}

export interface MemberView {
  ruleId: string;
  barcode: string;
  title: string;
  facts: ProductFacts;
  addedBy: AddedBy;
  checkedAt: string;
  checkedText: string | null;
  /** Its list isn't the one it was checked against. */
  changed: boolean;
  /** Why the brand rule wouldn't take it in now, or null when it would. */
  notTakenIn: string | null;
  /** For a changed one: what checking it against its new list says, with the brand rule's evidence. */
  recheck: Recheck | null;
  read: BrandProductRead;
}

export interface Recheck {
  /** Why it can't be, or empty when it can. */
  problems: string[];
  statement: string;
  /** What its answers become, from what they are while it doesn't count. */
  changes: string[];
  /** Active rules its rule would meet, in words. */
  related: string[];
  needsOpened: boolean;
  /** What's on screen, for the function to compare (memberKey). */
  key: string;
}

/**
 * Each of a brand rule's products, those with something to look at first. `members` can be older than
 * `rules`, when loading them again failed: one that's been retired since isn't among them.
 */
export function memberViews(
  members: readonly ReadMemberRow[],
  brand: BrandRuleRow,
  rules: readonly RuleRow[],
  release: KnowledgeBaseRelease,
  today: string,
): MemberView[] {
  const { rule } = storedRule(brand);
  const context = judgeContext(rules, brand.id, release, today);
  const active = new Map(rules.filter((r) => r.status === 'active').map((r) => [r.id, r]));
  return members
    .filter((m) => active.has(m.rule_id))
    .map((m): MemberView => {
      const { product } = m;
      const changed = m.facts.ingredients?.fingerprint !== m.checked_fingerprint;
      const taken = brandTakesIn(rule, product.read.facts);
      return {
        ruleId: m.rule_id,
        barcode: product.barcode,
        title: product.title,
        facts: m.facts,
        addedBy: m.added_by,
        checkedAt: m.checked_at,
        checkedText: m.checked_text,
        changed,
        notTakenIn: taken.takenIn ? null : NOT_TAKEN_IN[taken.why],
        recheck:
          changed && taken.takenIn
            ? recheckOf(brand, sourceRule(active.get(m.rule_id)!), product, context)
            : null,
        read: product,
      };
    })
    .sort(
      (a, b) =>
        rank(a) - rank(b) || a.title.localeCompare(b.title) || (a.barcode < b.barcode ? -1 : 1),
    );
}

const rank = (m: MemberView) => (m.notTakenIn !== null ? 0 : m.changed ? 1 : 2);

function recheckOf(
  brand: BrandRuleRow,
  existing: SourceRule,
  { read }: BrandProductRead,
  { active, rulesValid, release, today }: JudgeContext,
): Recheck {
  const { rule, evidence } = storedRule(brand);
  const on = new Set(read.ingredients);
  // As the function loads them: every active rule for the ingredients on the list.
  const result = recheckMember(rule, evidence, existing, read, {
    rules: active.filter((r) => on.has(r.ingredient)),
    rulesValid,
    kb: release.knowledgeBase,
    release: release.version,
    today,
  });
  if (!('check' in result)) {
    const problems = ['We don’t have its ingredient list.'];
    return { problems, statement: '', changes: [], related: [], needsOpened: false, key: '' };
  }
  const [said] = result.check.rules;
  return {
    problems: result.check.problems,
    statement: said?.statement ?? '',
    changes: changesOf(result.check.effects, release.knowledgeBase),
    related: said?.related.map((r) => r.text) ?? [],
    needsOpened: result.check.needsConfirmedEvidence,
    key: result.key,
  };
}

/** What a product's answers go back to without its brand rule's rule. */
export function withoutItsRule(
  member: MemberView,
  rules: readonly RuleRow[],
  release: KnowledgeBaseRelease,
): string[] {
  const { label, product, list } = member.read.read;
  if (label === null || list === null) return [];
  const kb = release.knowledgeBase;
  const active = rules.filter((r) => r.status === 'active').map(sourceRule);
  const now = rulesForProduct(active, product, list.fingerprint);
  const after = rulesForProduct(
    active.filter((r) => r.id !== member.ruleId),
    product,
    list.fingerprint,
  );
  const effects: RuleEffect[] = kb.diets.flatMap((diet) =>
    diet.presets.map((preset) => ({
      diet: diet.id,
      preset,
      before: judgeLabel(label, { diet: diet.id, preset }, now, kb).verdict,
      after: judgeLabel(label, { diet: diet.id, preset }, after, kb).verdict,
    })),
  );
  return changesOf(effects, kb);
}

/** The products an exception names, which adding it retires. */
export function namedBy(exception: SentException, members: readonly MemberView[]): MemberView[] {
  return members.filter((m) => isException(asException(exception), memberProduct(m.facts).facts));
}
