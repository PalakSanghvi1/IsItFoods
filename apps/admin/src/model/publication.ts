/**
 * What phones have, next to what's decided here. A rule reaches phones only with the next published
 * release, so an approval or a retirement isn't there yet until then. Plain and tested.
 */
import {
  buildRelease,
  namesFrom,
  printedBarcode,
  readRelease,
  saysTheSame,
  type KnowledgeBase,
  type KnowledgeBaseRelease,
  type SourceRule,
} from '@isitfoods/engine';
import type { RuleRow } from '../api/types.ts';
import { dayMonthYear } from './format.ts';
import { sourceRule } from './review.ts';

export interface Publication {
  /** Active here, and not in the release. */
  toAdd: string[];
  /** In the release, but not as it is here: checked again since. */
  toChange: string[];
  /** In the release, and not active here any more. */
  toRemove: string[];
}

export function publication(
  rows: readonly RuleRow[],
  released: readonly SourceRule[],
): Publication {
  const active = new Map(
    rows.filter((r) => r.status === 'active').map((r) => [r.id, content(sourceRule(r))]),
  );
  const published = new Map(released.map((r) => [r.id, content(r)]));
  return {
    toAdd: [...active.keys()].filter((id) => !published.has(id)),
    toChange: [...active]
      .filter(([id, said]) => published.has(id) && published.get(id) !== said)
      .map(([id]) => id),
    toRemove: [...published.keys()].filter((id) => !active.has(id)),
  };
}

/** The sentence about it, or null when phones have everything. */
export function publicationNote({ toAdd, toChange, toRemove }: Publication): string | null {
  const toPublish = toAdd.length + toChange.length;
  const parts = [
    toPublish > 0 && `${rules(toPublish)} to publish`,
    toRemove.length > 0 && `${rules(toRemove.length)} to take away`,
  ].filter(Boolean);
  if (parts.length === 0) return null;
  return `Phones don’t have your latest decisions yet: ${parts.join(' and ')}.`;
}

/**
 * What publishing would send: the active rules, on the ingredient database that's published. The
 * admin-review function works it out again and refuses another version. `problems` is why a phone
 * would refuse it.
 */
export function nextRelease(
  rows: readonly RuleRow[],
  release: KnowledgeBaseRelease,
): { version: string; problems: string[] } {
  const active = rows.filter((r) => r.status === 'active').map(sourceRule);
  const next = buildRelease(release.knowledgeBase, active);
  return { version: next.version, problems: readRelease(next).problems };
}

/** What isn't on phones yet for one brand rule's products. */
export interface BrandChanges extends Publication {
  brandRuleId: string;
}

/**
 * The same changes, with those of each brand rule's products together, so a brand with hundreds is
 * one line. `others` are the rules in none, and any that aren't here any more.
 */
export function byBrandRule(
  changes: Publication,
  rows: readonly RuleRow[],
): { brands: BrandChanges[]; others: Publication } {
  const brandOf = new Map(rows.map((r) => [r.id, r.brand_rule_id ?? null]));
  const brands = new Map<string, BrandChanges>();
  const others: Publication = { toAdd: [], toChange: [], toRemove: [] };
  for (const kind of ['toAdd', 'toChange', 'toRemove'] as const) {
    for (const id of changes[kind]) {
      const brandRuleId = brandOf.get(id) ?? null;
      if (brandRuleId === null) {
        others[kind].push(id);
        continue;
      }
      const its = brands.get(brandRuleId) ?? { brandRuleId, toAdd: [], toChange: [], toRemove: [] };
      its[kind].push(id);
      brands.set(brandRuleId, its);
    }
  }
  return { brands: [...brands.values()], others };
}

/** "187 products more, 2 checked again, 1 fewer". */
export function brandChangesLine({ toAdd, toChange, toRemove }: Publication): string {
  const more = [
    { count: toAdd.length, word: 'more' },
    { count: toChange.length, word: 'checked again' },
    { count: toRemove.length, word: 'fewer' },
  ].filter(({ count }) => count > 0);
  return more
    .map(({ count, word }, i) =>
      i === 0 ? `${count} ${count === 1 ? 'product' : 'products'} ${word}` : `${count} ${word}`,
    )
    .join(', ');
}

function rules(count: number): string {
  return count === 1 ? '1 rule' : `${count} rules`;
}

/**
 * How a rule that phones have is different here, in words: after it was checked again, usually the
 * list it's checked against and its evidence.
 */
export function whatChanged(row: RuleRow, released: SourceRule, kb: KnowledgeBase): string[] {
  const now = sourceRule(row);
  const changed: string[] = [];
  const spot = (r: SourceRule) =>
    JSON.stringify([r.scope, r.scopeId, r.market, r.ingredient, r.within ?? null]);
  if (spot(now) !== spot(released)) changed.push('It’s for something else than on phones.');
  if (!saysTheSame(now, released)) {
    changed.push(`On phones it comes from ${namesFrom(kb).said(released)}.`);
  }
  const had = new Map(released.verifiedLabels.map((l) => [l.product, l.fingerprint]));
  const has = new Map(now.verifiedLabels.map((l) => [l.product, l.fingerprint]));
  const name = (barcode: string) =>
    row.scope === 'product' ? '' : ` of ${printedBarcode(barcode)}`;
  for (const [barcode, fingerprint] of has) {
    if (!had.has(barcode)) changed.push(`It’s checked against the list${name(barcode)} now too.`);
    else if (had.get(barcode) !== fingerprint) {
      changed.push(`It’s checked against another list${name(barcode)} than on phones.`);
    }
  }
  for (const barcode of had.keys()) {
    if (!has.has(barcode))
      changed.push(`It isn’t checked against the list${name(barcode)} any more.`);
  }
  if (now.evidence.date !== released.evidence.date) {
    const [date, before] = [now.evidence.date, released.evidence.date].map(dayMonthYear);
    changed.push(`Its evidence is from ${date}. On phones it’s from ${before}.`);
  }
  if (now.evidence.kind !== released.evidence.kind) {
    changed.push('Its evidence is of another kind than on phones.');
  }
  return changed;
}

/** A rule's content as text, whatever order its keys and labels come in. */
function content(rule: SourceRule): string {
  return JSON.stringify([
    rule.scope,
    rule.scopeId,
    rule.market,
    rule.ingredient,
    rule.within ?? null,
    rule.comesFrom,
    rule.usesAll ?? false,
    rule.verifiedLabels.map((l) => `${l.product}=${l.fingerprint}`).sort(),
    rule.evidence.kind,
    rule.evidence.date,
  ]);
}
