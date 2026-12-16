/**
 * What a diet makes of where an ingredient comes from: the one place that turns source categories
 * into an ingredient's verdict (`judgeLabel` uses it), and whether a shopper's claim about an
 * ingredient's source would make verdicts stricter or safer (the correction form, build plan step
 * 5.2). The rules engine decides both; AI never does (CLAUDE.md, rule 1).
 *
 * No imports, so the Edge Functions can import this file from Deno as it is.
 */

/** An ingredient's verdict from its sources alone, before the shopper's own overrides. */
export type SourceVerdict = 'yes' | 'cant_confirm' | 'no';

/**
 * - No: it always contains something the diet excludes, or every place it can come from is.
 * - Can't confirm: some of the places it can come from are excluded.
 * - Yes: nothing it involves is excluded.
 */
export function sourceVerdict(
  alwaysContains: readonly string[],
  mayComeFrom: readonly string[],
  excluded: ReadonlySet<string>,
): SourceVerdict {
  if (alwaysContains.some((c) => excluded.has(c))) return 'no';
  const excludedMaybe = mayComeFrom.filter((c) => excluded.has(c));
  if (mayComeFrom.length > 0 && excludedMaybe.length === mayComeFrom.length) return 'no';
  return excludedMaybe.length > 0 ? 'cant_confirm' : 'yes';
}

/** An ingredient database entry, as far as its sources go. */
export interface SourceEntry {
  alwaysContains?: readonly string[];
  mayComeFrom?: readonly string[];
}

/** A diet, as far as what it excludes goes: always, and with each setting that's on. */
export interface DietExclusions {
  id: string;
  excluded: readonly string[];
  settings: readonly { categories: readonly string[] }[];
}

/**
 * The diets for which a claim would make an ingredient's verdict safer (less strict) or stricter,
 * with some combination of the diet's settings. A diet can be in both lists, or in neither.
 */
export interface ClaimDirection {
  safer: string[];
  stricter: string[];
}

/** More relevant settings than this aren't tried one combination at a time (2^16 of them). */
const MAX_COMBINED_SETTINGS = 16;

const STRICTNESS: Record<SourceVerdict, number> = { yes: 0, cant_confirm: 1, no: 2 };

/**
 * Whether the claim "this ingredient comes from these categories" would make verdicts safer or
 * stricter. Once verified, such a claim becomes a rule, which replaces the ingredient's "may come
 * from" list (`judgeLabel`). So for each diet, and each combination of its settings, this compares
 * the ingredient's verdict with its database list against its verdict with the claim's
 * categories.
 *
 * - What it's compared with: the database's list, and each active rule's sources for the
 *   ingredient (`ruleSources`), since a rule may already have replaced the list for some products.
 *   A claim is safer if it's safer against any of them. A list a qualifier or the allergen
 *   statement narrowed for one product is part of the database's list, and with a claim of one
 *   category that never turns a safer claim into a stricter-only one; tied rules' sources
 *   together are covered by each rule's on its own.
 * - Only settings whose categories the ingredient or the claim involves are combined: the others
 *   change neither verdict.
 * - The shopper's personal overrides aren't considered. They apply to the shopper alone.
 * - A claim that names no category says nothing about the source: neither safer nor stricter.
 */
export function claimDirection(
  entry: SourceEntry,
  comesFrom: readonly string[],
  diets: readonly DietExclusions[],
  ruleSources: readonly (readonly string[])[] = [],
): ClaimDirection {
  const result: ClaimDirection = { safer: [], stricter: [] };
  if (comesFrom.length === 0) return result;
  const alwaysContains = entry.alwaysContains ?? [];
  const baselines = distinctLists([entry.mayComeFrom ?? [], ...ruleSources]);
  const involved = new Set([...alwaysContains, ...baselines.flat(), ...comesFrom]);

  for (const diet of diets) {
    const settings = diet.settings
      .map((s) => s.categories.filter((c) => involved.has(c)))
      .filter((categories) => categories.length > 0);
    let safer = false;
    let stricter = false;
    if (settings.length > MAX_COMBINED_SETTINGS) {
      // Too many to try: count it as both, so the claim needs evidence.
      safer = stricter = true;
    } else {
      for (let on = 0; on < 2 ** settings.length; on++) {
        const excluded = new Set(diet.excluded);
        settings.forEach((categories, i) => {
          if (on & (2 ** i)) for (const c of categories) excluded.add(c);
        });
        const after = STRICTNESS[sourceVerdict(alwaysContains, comesFrom, excluded)];
        for (const baseline of baselines) {
          const before = STRICTNESS[sourceVerdict(alwaysContains, baseline, excluded)];
          if (after < before) safer = true;
          if (after > before) stricter = true;
        }
      }
    }
    if (safer) result.safer.push(diet.id);
    if (stricter) result.stricter.push(diet.id);
  }
  return result;
}

/**
 * Each list once, in the order they came. A brand rule's products are thousands of rules that all say
 * the same, and comparing a claim with one of them says as much as comparing it with each. The same
 * categories in another order count as another list, which costs a comparison and changes nothing.
 */
function distinctLists(lists: readonly (readonly string[])[]): (readonly string[])[] {
  const kept: (readonly string[])[] = [];
  for (const list of lists) {
    const known = kept.some((k) => k.length === list.length && k.every((c, i) => c === list[i]));
    if (!known) kept.push(list);
  }
  return kept;
}

/**
 * Whether a claim needs evidence before it can be sent: every claim does, unless it can only make
 * verdicts stricter. A safer claim, one that's safer for one diet and stricter for another, one
 * that changes nothing, and one that names no source all need it.
 */
export function needsEvidence(direction: ClaimDirection): boolean {
  return direction.safer.length > 0 || direction.stricter.length === 0;
}

/** A claim's direction in one word, as `submissions.direction` stores it. */
export type Direction = 'safer' | 'stricter' | 'mixed' | 'no_change';

/**
 * - `safer`: it can only make verdicts less strict.
 * - `stricter`: it can only make them stricter, so it needs no evidence.
 * - `mixed`: less strict with some settings and stricter with others.
 * - `no_change`: it changes no verdict.
 */
export function overallDirection(direction: ClaimDirection): Direction {
  const safer = direction.safer.length > 0;
  const stricter = direction.stricter.length > 0;
  if (safer && stricter) return 'mixed';
  if (safer) return 'safer';
  return stricter ? 'stricter' : 'no_change';
}
