import type { LabelChanges, LabelListChange } from '../api/types.ts';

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

/** What the Label changes section's count says waits for the owner. */
export function labelChangesCount(changes: LabelChanges): number {
  return changes.rechecks.length + changes.photos.length + listChanges(changes).unseen.length;
}

/** The line about photos the daily clean-up should have deleted, or null when it's keeping up. */
export function overdueNote(changes: LabelChanges): string | null {
  const overdue = changes.photos_overdue ?? 0;
  if (overdue <= 0) return null;
  const photos = overdue === 1 ? '1 label photo is' : `${overdue} label photos are`;
  return `${photos} more than two days past the time they’re kept, so the daily clean-up may not be running. Look at the photo-cleanup function’s logs in Supabase.`;
}
