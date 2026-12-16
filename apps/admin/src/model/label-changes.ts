import type { LabelChanges, LabelListChange, Recheck, RuleRow } from '../api/types.ts';

/**
 * The lists shoppers' photos changed (step 6.1b), split into those the owner hasn't seen yet and
 * the ones seen last. Older databases don't send them: none.
 */
export function listChanges(changes: LabelChanges): {
  unseen: LabelListChange[];
  seen: LabelListChange[];
} {
  const all = changes.list_changes ?? [];
  return {
    unseen: all.filter((c) => c.seen_at === null),
    seen: all.filter((c) => c.seen_at !== null),
  };
}

/**
 * The rules to check again here, and how many of each brand rule's products have a changed list. Those
 * are checked again from their brand rule's card, with its evidence: the database refuses them here.
 */
export function splitRechecks(
  rechecks: readonly Recheck[],
  rules: readonly RuleRow[],
): { own: Recheck[]; brands: { brandRuleId: string; products: number }[] } {
  const brandOf = new Map(rules.map((r) => [r.id, r.brand_rule_id ?? null]));
  const brands = new Map<string, number>();
  const own: Recheck[] = [];
  for (const recheck of rechecks) {
    const brandRuleId = brandOf.get(recheck.rule_id) ?? null;
    if (brandRuleId === null) own.push(recheck);
    else brands.set(brandRuleId, (brands.get(brandRuleId) ?? 0) + 1);
  }
  return {
    own,
    brands: [...brands].map(([brandRuleId, products]) => ({ brandRuleId, products })),
  };
}

/**
 * What the Label changes section's count says waits for the owner, a brand rule's products together
 * as one.
 */
export function labelChangesCount(changes: LabelChanges, rules: readonly RuleRow[]): number {
  const { own, brands } = splitRechecks(changes.rechecks, rules);
  return own.length + brands.length + changes.photos.length + listChanges(changes).unseen.length;
}

/** The line about photos the daily clean-up should have deleted, or null when it's keeping up. */
export function overdueNote(changes: LabelChanges): string | null {
  const overdue = changes.photos_overdue ?? 0;
  if (overdue <= 0) return null;
  const photos = overdue === 1 ? '1 label photo is' : `${overdue} label photos are`;
  return `${photos} more than two days past the time they’re kept, so the daily clean-up may not be running. Look at the photo-cleanup function’s logs in Supabase.`;
}
