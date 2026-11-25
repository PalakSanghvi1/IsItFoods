/**
 * What phones have, next to what's decided here. A rule reaches phones only with the next published
 * release, so an approval or a retirement isn't there yet until then. Plain and tested.
 */
import {
  buildRelease,
  readRelease,
  type KnowledgeBaseRelease,
  type SourceRule,
} from '@isitfoods/engine';
import type { RuleRow } from '../api/types.ts';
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
