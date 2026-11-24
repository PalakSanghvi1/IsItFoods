/**
 * What phones have, next to what's decided here. A rule reaches phones only with the next published
 * release (`npm run kb:publish`), so an approval or a retirement isn't there yet until then. Plain
 * and tested.
 */
import type { SourceRule } from '@isitfoods/engine';
import type { RuleRow } from '../api/types.ts';
import { sourceRule } from './review.ts';

export interface Publication {
  /** Active here, and not in the release, or not as it is there. */
  toPublish: string[];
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
    toPublish: [...active].filter(([id, said]) => published.get(id) !== said).map(([id]) => id),
    toRemove: [...published.keys()].filter((id) => !active.has(id)),
  };
}

/** The sentence about it, or null when phones have everything. */
export function publicationNote({ toPublish, toRemove }: Publication): string | null {
  const parts = [
    toPublish.length > 0 && `${rules(toPublish.length)} to publish`,
    toRemove.length > 0 && `${rules(toRemove.length)} to take away`,
  ].filter(Boolean);
  if (parts.length === 0) return null;
  return `Phones don’t have your latest decisions yet: ${parts.join(' and ')}. Run npm run kb:publish.`;
}

function rules(count: number): string {
  return count === 1 ? '1 rule' : `${count} rules`;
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
    rule.verifiedLabels.map((l) => `${l.product}=${l.fingerprint}`).sort(),
    rule.evidence.kind,
    rule.evidence.date,
  ]);
}
