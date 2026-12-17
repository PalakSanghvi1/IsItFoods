import type { LabelChanges, LabelListChange, Recheck, RuleRow } from '../api/types.ts';
import { listChanged } from './brand-cards.ts';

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
 * The rules to check again here. A brand rule's products are checked again from its card in the queue,
 * with its evidence: the database refuses them here, and leaves them out since step 5.6e.
 */
export function ownRechecks(
  rechecks: readonly Recheck[],
  rules: readonly RuleRow[],
): readonly Recheck[] {
  const brandOf = new Map(rules.map((r) => [r.id, r.brand_rule_id ?? null]));
  return rechecks.filter((r) => (brandOf.get(r.rule_id) ?? null) === null);
}

/** How many products of brand rules have another list now, which wait in the queue instead. */
export function brandProductsChanged(rules: readonly RuleRow[]): number {
  return rules.filter(
    (r) => r.status === 'active' && (r.brand_rule_id ?? null) !== null && listChanged(r),
  ).length;
}

/** What the Label changes section's count says waits for the owner there. */
export function labelChangesCount(changes: LabelChanges, rules: readonly RuleRow[]): number {
  return (
    ownRechecks(changes.rechecks, rules).length +
    changes.photos.length +
    listChanges(changes).unseen.length
  );
}

/** The line about photos the daily clean-up should have deleted, or null when it's keeping up. */
export function overdueNote(changes: LabelChanges): string | null {
  const overdue = changes.photos_overdue ?? 0;
  if (overdue <= 0) return null;
  const photos = overdue === 1 ? '1 label photo is' : `${overdue} label photos are`;
  return `${photos} more than two days past the time they’re kept, so the daily clean-up may not be running. Look at the photo-cleanup function’s logs in Supabase.`;
}
