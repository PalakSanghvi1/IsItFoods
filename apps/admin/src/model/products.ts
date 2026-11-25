/**
 * Finding a product to write a rule for, by its barcode or its name, and what's already there for
 * it. Plain and tested.
 */
import { normalizeBarcode, type ApprovalRule } from '@isitfoods/engine';
import type { FoundProduct, QueueItem, RuleRow } from '../api/types.ts';
import { isOpen } from './queue.ts';
import type { ReadProduct } from './review.ts';

export type Search =
  | { kind: 'barcode'; barcode: string }
  | { kind: 'name'; text: string }
  | { kind: 'problem'; text: string };

/** What was typed: the numbers of a barcode, with or without its spaces, or part of a name. */
export function readSearch(typed: string): Search {
  const text = typed.trim();
  const digits = text.replace(/[\s-]/g, '');
  if (/^\d{6,}$/.test(digits)) {
    const barcode = normalizeBarcode(digits);
    return barcode === undefined
      ? { kind: 'problem', text: 'That isn’t a whole barcode. Check its numbers.' }
      : { kind: 'barcode', barcode };
  }
  return text.length < 3
    ? { kind: 'problem', text: 'Type a barcode’s numbers, or three letters or more of a name.' }
    : { kind: 'name', text };
}

/**
 * One result for each product, the best-ranked one: one that's in both tables can be found under
 * two names.
 */
export function foundOnce(rows: readonly FoundProduct[]): FoundProduct[] {
  const first = new Map<string, FoundProduct>();
  for (const row of rows) if (!first.has(row.barcode)) first.set(row.barcode, row);
  return [...first.values()];
}

/** Whether a result shows data from Open Food Facts, whose license asks for the credit. */
export function fromOpenFoodFacts(found: FoundProduct): boolean {
  return found.source === 'open_food_facts' || (found.claims?.length ?? 0) > 0;
}

/** A package's claims, as tags: "gluten_free" is "Gluten free". */
export function claimTags(claims: readonly string[] | null): string[] {
  return (claims ?? []).map((c) => {
    const words = c.replaceAll('_', ' ');
    return words.charAt(0).toUpperCase() + words.slice(1);
  });
}

/** The active rules for this product alone. */
export function activeRulesFor(rows: readonly RuleRow[], barcode: string): RuleRow[] {
  return rows.filter(
    (r) => r.status === 'active' && r.scope === 'product' && r.scope_id === barcode,
  );
}

/** The suggestions about this product that are still to decide. */
export function waitingFor(queue: readonly QueueItem[], barcode: string): QueueItem[] {
  return queue.filter((s) => s.barcode === barcode && isOpen(s.status));
}

/**
 * The rule to start the editor with: the first place on the list that's open and has none yet, with
 * nothing said about where it comes from.
 */
export function blankRules({ product, places, rules }: ReadProduct): ApprovalRule[] {
  const taken = rules.filter((r) => r.scope === 'product' && r.scopeId === product.barcode);
  const spots = places.map(({ ingredient, inside, settledByList }) => {
    const within = inside.at(-1) ?? null;
    const free = !taken.some((r) => r.ingredient === ingredient && (r.within ?? null) === within);
    return { rule: { ingredient, within, comesFrom: [] }, free, open: free && !settledByList };
  });
  const start = spots.find((s) => s.open) ?? spots.find((s) => s.free) ?? spots[0];
  return start ? [start.rule] : [];
}
