/**
 * The review queue: the mockup's filters, and what each card says. Plain and tested.
 */
import type { Direction, KnowledgeBase } from '@isitfoods/engine';
import type { ProductNames, QueueItem, Status } from '../api/types.ts';
import { entryName } from './review.ts';
import type { UnknownIngredient } from './unrecognized.ts';

export type Filter = 'all' | 'safer' | 'stricter' | 'new';

export const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'safer', label: 'Makes it safer' },
  { id: 'stricter', label: 'Makes it stricter' },
  { id: 'new', label: 'New ingredients' },
];

export type Tone = 'safer' | 'stricter' | 'new' | 'neutral';

/** What a claim would do, from the rules engine. "Something else" names no source, so it has none. */
export function directionPill(direction: Direction | null): { label: string; tone: Tone } {
  switch (direction) {
    case 'safer':
      return { label: 'Makes it safer', tone: 'safer' };
    case 'stricter':
      return { label: 'Makes it stricter', tone: 'stricter' };
    case 'mixed':
      return { label: 'Safer and stricter', tone: 'new' };
    case 'no_change':
      return { label: 'Changes nothing', tone: 'neutral' };
    case null:
      return { label: 'Something else', tone: 'neutral' };
  }
}

export const STATUS_LABELS: Record<Status, string> = {
  pending: 'Waiting',
  needs_info: 'Asked for info',
  approved: 'Approved',
  rejected: 'Rejected',
  done: 'Done without a rule',
};

/** Still to decide. */
export function isOpen(status: Status): boolean {
  return status === 'pending' || status === 'needs_info';
}

export type Card =
  | { kind: 'suggestion'; key: string; item: QueueItem }
  | { kind: 'new'; key: string; item: UnknownIngredient };

/**
 * The cards a filter shows: suggestions first, newest first, then new ingredients. A word the owner
 * has reviewed is with what's decided.
 */
export function cardsFor(
  filter: Filter,
  decided: boolean,
  suggestions: readonly QueueItem[],
  unknown: readonly UnknownIngredient[],
): Card[] {
  const shown = suggestions.filter((s) => {
    if (isOpen(s.status) === decided) return false;
    switch (filter) {
      case 'all':
        return true;
      case 'safer':
        return s.direction === 'safer' || s.direction === 'mixed';
      case 'stricter':
        return s.direction === 'stricter' || s.direction === 'mixed';
      case 'new':
        return false;
    }
  });
  const added =
    filter !== 'all' && filter !== 'new'
      ? []
      : unknown.filter((u) => (u.review !== null) === decided);
  return [
    ...shown.map((item): Card => ({ kind: 'suggestion', key: item.id, item })),
    ...added.map((item): Card => ({ kind: 'new', key: `new-${item.key}`, item })),
  ];
}

/** A suggestion's title: the ingredient it's about, or "Something else". */
export function suggestionTitle(item: Pick<QueueItem, 'ingredient_id'>, kb: KnowledgeBase): string {
  return entryName(item.ingredient_id, kb) ?? 'Something else';
}

/** "[Brand] Cheddar Crackers", from names as their source printed them, or the barcode. */
export function productTitle(product: ProductNames | null, barcode: string | null): string {
  const name = product?.name ?? null;
  const brand = product?.brand ?? null;
  const named =
    name !== null && brand !== null && name.toLowerCase().startsWith(brand.toLowerCase());
  return [named ? null : brand, name].filter(Boolean).join(' · ') || barcode || 'No product';
}
