/**
 * The "Suggest a correction" form (build plan step 5.2), from the mockup: what the suggestion is
 * about, what the shopper found out, which products it covers, and the evidence. Plain TypeScript
 * with no React Native imports, so the tests run it in Node.
 *
 * A claim names one of the places an ingredient can come from, in the ingredient database's words
 * for shoppers (the owner's choice, 2026-11-24). Whether it would make verdicts stricter or safer comes
 * from the rules engine, compared with the ingredient's list and every active rule for it, as on
 * the server. The server decides in the end, with its own copy of the rules.
 */
import {
  claimDirection,
  judgeLabel,
  needsEvidence,
  overallDirection,
  sourceAnswers,
  type Direction,
  type KnowledgeBase,
  type SourceRule,
  type Verdict,
} from '@isitfoods/engine';

import { dietChoices, dietName, type Preferences } from '../diets/preferences';
import { entryLabel } from '../ingredient/entry';
import { entryInProduct } from '../result/explain';
import type { DietJudgement } from '../scan/product';
import { verdictLabels } from '../theme/tokens';

/** A diet's verdict, named as the app names the diet. */
export interface DietVerdictLine {
  diet: string;
  verdict: Verdict;
}

/** An ingredient on the product's list that a claim can settle. */
export interface Subject {
  entryId: string;
  name: string;
  /** Its verdict now, for each checked diet. */
  verdicts: DietVerdictLine[];
}

/** One answer to "Where does this ingredient come from?": from this category, and no other. */
export interface ClaimOption {
  category: string;
  /** In the ingredient database's words for shoppers (the engine's sourceAnswers). */
  label: string;
  /** What it rules out about how it's made, or null. */
  detail: string | null;
  /** What each checked diet would make of the ingredient if it's true, with the shopper's settings. */
  wouldBe: DietVerdictLine[];
  direction: Direction;
  needsEvidence: boolean;
}

export type Scope = 'product' | 'product_line' | 'brand';

export interface ScopeOption {
  scope: Scope;
  label: string;
}

/** The form as the shopper has filled it in. */
export interface CorrectionDraft {
  /** An ingredient's entry id, 'product' for something else about the product, or null. */
  subject: string | null;
  /** One of the ingredient's categories, 'other' for something else, or null. */
  claim: string | null;
  hasPhoto: boolean;
  link: string;
  note: string;
}

export const MAX_NOTE_CHARS = 2000;
export const MAX_LINK_CHARS = 2000;

export const SAFER_NOTE =
  'This could make the product OK to eat, so it needs evidence before it changes anything.';
export const STRICTER_NOTE = 'This makes the verdict stricter, so it’s reviewed faster.';
export const NEEDS_EVIDENCE =
  'Add evidence first: a screenshot, photo, link, or a note about what you found.';
export const NEEDS_NOTE = 'Tell us what you found first.';
export const BAD_LINK = 'That link isn’t a web address. Check it, or leave it out.';

/**
 * The ingredients on the list that a claim can settle: entries that can come from more than one
 * kind of place. Those with a verdict to check come first, worst first, then in the list's order.
 */
export function claimSubjects(judgements: DietJudgement[], kb: KnowledgeBase): Subject[] {
  const seen: string[] = [];
  for (const j of judgements) {
    for (const node of allNodes(j.verdict.ingredients)) {
      for (const m of node.matches) if (!seen.includes(m.ingredientId)) seen.push(m.ingredientId);
    }
  }
  const subjects = seen.flatMap((id): Subject[] => {
    const entry = kb.ingredients.find((i) => i.id === id);
    if (!entry || (entry.mayComeFrom ?? []).length === 0) return [];
    const verdicts = entryInProduct(id, judgements, kb).map((d) => ({
      diet: d.name,
      verdict: d.verdict,
    }));
    return [{ entryId: id, name: entry.name, verdicts }];
  });
  const worst = (s: Subject) => Math.max(0, ...s.verdicts.map((v) => SEVERITY[v.verdict]));
  return subjects
    .map((s, i) => ({ s, i }))
    .sort((a, b) => worst(b.s) - worst(a.s) || a.i - b.i)
    .map(({ s }) => s);
}

/** Each place it can come from, as an answer to "Where does this ingredient come from?". */
export function claimOptions(
  entryId: string,
  prefs: Preferences,
  kb: KnowledgeBase,
  /** The downloaded active rules. Each one's sources for this ingredient count, whatever its scope. */
  rules: readonly SourceRule[] = [],
): ClaimOption[] {
  const entry = kb.ingredients.find((i) => i.id === entryId);
  if (!entry) return [];
  const ruleSources = rules.filter((r) => r.ingredient === entry.id).map((r) => r.comesFrom);
  const label = entryLabel(entry);
  const choices = dietChoices(prefs, kb);
  return sourceAnswers(entry, kb).map(({ category, text, detail }) => {
    // The engine judges the ingredient as if a verified rule said so.
    const rule: SourceRule = {
      id: 'claim',
      scope: 'product',
      scopeId: 'claim',
      market: 'US',
      ingredient: entry.id,
      comesFrom: [category],
      verifiedLabels: [{ product: 'claim', fingerprint: '' }],
      evidence: { kind: 'community_report', date: '2026-01-01' },
    };
    const wouldBe = choices.map((choice) => {
      const diet = kb.diets.find((d) => d.id === choice.diet)!;
      return {
        diet: dietName(diet, prefs.diets[diet.id]!),
        verdict: judgeLabel(label, choice, { rules: [rule], stale: [] }, kb).verdict,
      };
    });
    const direction = claimDirection(entry, [category], kb.diets, ruleSources);
    return {
      category,
      label: text,
      detail,
      wouldBe,
      direction: overallDirection(direction),
      needsEvidence: needsEvidence(direction),
    };
  });
}

/**
 * What the picked answer would make of the ingredient, diets with the same verdict together: "If
 * that's right, this ingredient is: Yes for Vegetarian. No for Vegan and Jain · Standard." Only
 * shown for the answer picked: under every answer, it would nudge shoppers to the one they want.
 * Null when no diet is checked.
 */
export function ifRightLine(wouldBe: DietVerdictLine[]): string | null {
  const groups = VERDICT_ORDER.flatMap((verdict) => {
    const diets = wouldBe.filter((w) => w.verdict === verdict).map((w) => w.diet);
    return diets.length > 0 ? [`${verdictLabels[verdict]} for ${joinAnd(diets)}.`] : [];
  });
  return groups.length > 0 ? `If that’s right, this ingredient is: ${groups.join(' ')}` : null;
}

/** "Vegetarian: Can't confirm · Jain · Standard: No" */
export function verdictsLine(verdicts: DietVerdictLine[]): string {
  return verdicts.map((v) => `${v.diet}: ${verdictLabels[v.verdict]}`).join(' · ');
}

/** The note under a chosen claim, or null when there's nothing to say. */
export function directionNote(option: ClaimOption): string | null {
  if (!option.needsEvidence) return STRICTER_NOTE;
  return option.direction === 'safer' || option.direction === 'mixed' ? SAFER_NOTE : null;
}

/**
 * Which products the claim covers. We rarely know a product's line, only its brand's name, so
 * without a brand only the product itself is offered.
 */
export function scopeOptions(brand: string | null): ScopeOption[] {
  const options: ScopeOption[] = [{ scope: 'product', label: 'Just this product' }];
  if (brand) {
    options.push(
      { scope: 'product_line', label: `${brand} products like this one` },
      { scope: 'brand', label: `Everything from ${brand}` },
    );
  }
  return options;
}

/**
 * The link as it's sent: trimmed, with "https://" added when the shopper left the scheme out, or
 * null when there's none. Undefined when it isn't a web address.
 */
export function normalizeLink(text: string): string | null | undefined {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  const link = /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`;
  if (link.length > MAX_LINK_CHARS || /\s/.test(link)) return undefined;
  try {
    const url = new URL(link);
    const web =
      (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname.includes('.');
    return web ? link : undefined;
  } catch {
    return undefined;
  }
}

/**
 * What's missing or wrong before the form can be sent, with the mockup's messages, or null. The
 * server checks the same, and has the last word.
 */
export function correctionProblem(
  draft: CorrectionDraft,
  option: ClaimOption | undefined,
): string | null {
  if (draft.subject === null) return 'Pick the ingredient first.';
  const other = draft.subject === 'product' || draft.claim === 'other';
  if (!other && !option) return 'Pick where it comes from first.';
  const note = draft.note.trim();
  if (other && note === '') return NEEDS_NOTE;
  const link = normalizeLink(draft.link);
  if (link === undefined) return BAD_LINK;
  if (note.length > MAX_NOTE_CHARS) return 'Keep the note to 2,000 characters.';
  const hasEvidence = draft.hasPhoto || link !== null || note !== '';
  if (!hasEvidence && (other || option?.needsEvidence)) return NEEDS_EVIDENCE;
  return null;
}

const VERDICT_ORDER: readonly Verdict[] = ['yes', 'cant_confirm', 'incomplete', 'no'];

function joinAnd(words: readonly string[]): string {
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

const SEVERITY: Record<Verdict, number> = { yes: 0, cant_confirm: 1, incomplete: 2, no: 3 };

interface Node {
  matches: { ingredientId: string }[];
  children: Node[];
}

function allNodes(nodes: readonly Node[]): Node[] {
  return nodes.flatMap((n) => [n, ...allNodes(n.children)]);
}
