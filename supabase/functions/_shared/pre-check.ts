/**
 * The AI pre-check of one suggestion (build plan step 5.3), for the reviewer. Claude reads the
 * evidence (evidence-reading.ts) and says what it states about the places on the product's list.
 * The rules engine does the rest (reviewSuggestion): whether that supports the claim, the
 * narrowest rule it supports, whether the rule is stricter or safer, and the active rules it would
 * conflict with. Nothing here changes a verdict, a rule or the suggestion's status.
 *
 * Haiku reads first. Sonnet reads again when Haiku's call fails, or its answer doesn't hold up: it
 * names a place or a source the list doesn't have, or quotes words that aren't where it says. If
 * Sonnet's doesn't either, the suggestion is left without a check, with the reason.
 *
 * Without evidence there's nothing to read, so Claude isn't called.
 *
 * Everything that reaches the network comes in through `deps`, so this file runs in Node for the
 * unit tests and in Deno on Supabase. Errors and logs never hold the shopper's evidence.
 */
import {
  matchLabel,
  type MatchedIngredient,
} from '../../../packages/engine/src/matcher/match-label.ts';
import { parseLabel } from '../../../packages/engine/src/parser/parse-label.ts';
import type { KnowledgeBaseRelease } from '../../../packages/engine/src/release/release.ts';
import {
  labelPlaces,
  openPlaces,
  placeRefs,
  type PlaceRef,
} from '../../../packages/engine/src/review/places.ts';
import {
  readReading,
  reviewSuggestion,
  type EvidenceReading,
  type RequestedScope,
  type Review,
  type ReviewContext,
} from '../../../packages/engine/src/review/review.ts';
import type { SourceRule } from '../../../packages/engine/src/rules/rules.ts';
import { fetchableHost, type EvidenceAttempt } from './claude-evidence-reader.ts';
import { HAIKU, SONNET, type LabelPhoto } from './claude-label-reader.ts';
import { EVIDENCE_PROMPT_VERSION, type EvidenceRequest } from './evidence-reading.ts';

/** What claim_submission_check answers: a suggestion taken for one run. */
export interface ClaimedSubmission {
  submission_id: string;
  attempt: number;
  ingredient_id: string | null;
  comes_from: string[] | null;
  requested_scope: string | null;
  label_fingerprint: string | null;
  evidence: { file_path: string | null; link: string | null; note: string | null } | null;
  /** lookup_product's answer, or null without a barcode. */
  lookup: {
    barcode: string;
    product: {
      name: string | null;
      brand: string | null;
      brand_id: string | null;
      product_line_id: string | null;
      manufacturer_id: string | null;
    } | null;
    ingredients: { text: string; source: string; source_date: string; fingerprint: string } | null;
  } | null;
}

/**
 * What's stored in submissions.ai_check. Bump the version when its shape changes. In version 1, the
 * reading's facts have no `says`, which reviewSuggestion still takes. Versions 1 and 2 have no
 * `places` (readingFits).
 */
export interface PreCheck {
  version: 1 | 2 | 3;
  /** What it was checked with, so the reviewer knows when to check it again. */
  checkedWith: {
    /** The model whose reading this is, or null when there was nothing to read. */
    model: string | null;
    prompt: string;
    /** The published ingredient database's version. */
    release: string;
    list: { fingerprint: string; source: string; date: string };
    /** Null without a link. */
    linkRead: boolean | null;
  };
  /** Claude's reading of the evidence, or null when none was sent. Not verified. */
  reading: EvidenceReading | null;
  /** The places the reading's facts point at by number, as they were. */
  places?: PlaceRef[];
  /** What the rules make of it. */
  review: Review;
  attempts: { model: string; error?: string; seconds: number; costUsd: number }[];
}

export interface PreCheckDeps {
  /** False until the function has a Claude API key. */
  ready: boolean;
  /** claim_submission_check: the suggestion, or null when there's nothing to do. */
  claim(submissionId: string): Promise<ClaimedSubmission | null>;
  /** The newest published release of the ingredient database. */
  loadRelease(): Promise<KnowledgeBaseRelease>;
  /** Every active rule for these ingredients. */
  loadRules(ingredients: string[]): Promise<SourceRule[]>;
  /** A photo from the evidence-photos bucket. */
  loadPhoto(path: string): Promise<LabelPhoto>;
  read(
    model: string,
    request: EvidenceRequest,
    photo: LabelPhoto | null,
    release: KnowledgeBaseRelease,
  ): Promise<EvidenceAttempt>;
  /** store_submission_check: false when this is no longer the run to store it. */
  store(
    submissionId: string,
    attempt: number,
    result: PreCheck | null,
    error: string | null,
  ): Promise<boolean>;
  /**
   * The daily AI budget across all shoppers: a run that's taken reserves from it before calling
   * Claude, and settles what it cost. Without it, nothing is reserved (the unit tests).
   */
  budget?: Budget;
  now(): Date;
}

export interface Budget {
  /**
   * Reserves one run (reserve_ai_budget): its id, or null when the budget is spent. Throws when the
   * budget couldn't be checked at all.
   */
  reserve(): Promise<string | null>;
  /** Records what the run cost (settle_ai_spend). Never throws. */
  settle(spendId: string, costUsd: number): Promise<void>;
}

/** Stored for the reviewer when the budget left no room for the run. */
export const NO_BUDGET =
  'It wasn’t checked: the daily AI budget for everyone was spent. Check it again later.';

/** Stored for the reviewer when the budget couldn't be checked, so Claude wasn't called. */
export const BUDGET_UNCHECKED =
  'It wasn’t checked: the daily AI budget couldn’t be checked just then. Check it again.';

/** Sonnet gets its 45 seconds only if they fit in the Edge Function's 150, with time to store. */
const LATEST_SONNET_MS = 75_000;

/** A reason the reviewer can read. Any other error is logged by its name alone. */
class CheckError extends Error {}

/**
 * Runs the pre-check of one suggestion and stores it. Never throws, since it runs after the
 * shopper has their answer: what goes wrong is stored for the reviewer.
 */
export async function runPreCheck(
  submissionId: string,
  deps: PreCheckDeps,
): Promise<'checked' | 'failed' | 'skipped'> {
  // Before taking it, so a missing key doesn't use up its runs.
  if (!deps.ready) return 'skipped';
  let claimed: ClaimedSubmission | null;
  try {
    claimed = await deps.claim(submissionId);
  } catch (error) {
    console.error('Taking a suggestion to pre-check failed:', nameOf(error));
    return 'skipped';
  }
  if (!claimed) return 'skipped';

  // Reserved from the daily budget before Claude is called, and settled at what the run cost.
  let spendId: string | null = null;
  if (deps.budget) {
    let reason: string | null = null;
    try {
      spendId = await deps.budget.reserve();
      if (spendId === null) reason = NO_BUDGET;
    } catch (error) {
      console.error('Reserving from the AI budget failed:', nameOf(error));
      reason = BUDGET_UNCHECKED;
    }
    if (reason !== null) {
      console.error('A pre-check wasn’t run:', reason);
      try {
        await deps.store(claimed.submission_id, claimed.attempt, null, reason);
      } catch (error) {
        console.error('Storing a pre-check failed:', nameOf(error));
      }
      return 'failed';
    }
  }

  // What this run's calls to Claude cost, whatever becomes of it.
  let spent = 0;
  const counted: PreCheckDeps = {
    ...deps,
    read: async (...args) => {
      const attempt = await deps.read(...args);
      spent += attempt.costUsd;
      return attempt;
    },
  };
  try {
    let result: PreCheck;
    try {
      result = await preCheck(claimed, counted);
    } catch (error) {
      const reason = error instanceof CheckError ? error.message : `It failed: ${nameOf(error)}.`;
      console.error('A pre-check failed:', reason);
      await deps.store(claimed.submission_id, claimed.attempt, null, reason);
      return 'failed';
    }
    const kept = await deps.store(claimed.submission_id, claimed.attempt, result, null);
    return kept ? 'checked' : 'skipped';
  } catch (error) {
    console.error('Storing a pre-check failed:', nameOf(error));
    return 'failed';
  } finally {
    if (deps.budget && spendId !== null) {
      try {
        await deps.budget.settle(spendId, spent);
      } catch (error) {
        console.error('Settling a pre-check failed:', nameOf(error));
      }
    }
  }
}

async function preCheck(claimed: ClaimedSubmission, deps: PreCheckDeps): Promise<PreCheck> {
  const started = deps.now();
  const { evidence, lookup } = claimed;
  const release = await deps.loadRelease();
  const kb = release.knowledgeBase;

  const list = lookup?.ingredients ?? { text: '', source: '', source_date: '', fingerprint: '' };
  const label = matchLabel(parseLabel(list.text), kb);
  const places = labelPlaces(label, kb);
  const open = openPlaces(places, claimed.ingredient_id);
  const rules = await deps.loadRules(ingredientsOf(label.ingredients));

  // Only a link the web fetch tool may open is shown to Claude as one.
  const link = evidence?.link ? openable(evidence.link) : null;
  const photo = evidence?.file_path ? await loadPhoto(evidence.file_path, deps) : null;
  const context: ReviewContext = {
    claim: {
      ingredient: claimed.ingredient_id,
      comesFrom: claimed.comes_from?.[0] ?? null,
      scope: scopeOf(claimed.requested_scope),
      fingerprint: claimed.label_fingerprint,
    },
    product: {
      barcode: lookup?.barcode ?? '',
      ...(lookup?.product?.product_line_id && { productLine: lookup.product.product_line_id }),
      ...(lookup?.product?.brand_id && { brand: lookup.product.brand_id }),
      ...(lookup?.product?.manufacturer_id && { manufacturer: lookup.product.manufacturer_id }),
    },
    productName: lookup?.product?.name ?? null,
    brandName: lookup?.product?.brand ?? null,
    list: {
      text: list.text,
      fingerprint: list.fingerprint,
      source: list.source,
      date: list.source_date,
    },
    label,
    places,
    rules,
    kb,
    hasPhoto: photo !== null,
    linkRead: evidence?.link ? false : null,
    today: started.toISOString().slice(0, 10),
  };

  const attempts: PreCheck['attempts'] = [];
  let model: string | null = null;
  let reading: EvidenceReading | null = null;
  if (evidence) {
    const request: EvidenceRequest = {
      productName: context.productName,
      brandName: context.brandName,
      listText: list.text,
      places: open,
      claim: context.claim,
      hasPhoto: photo !== null,
      link,
      note: evidence.note,
    };
    for (const tried of [HAIKU, SONNET]) {
      if (tried === SONNET && deps.now().getTime() - started.getTime() > LATEST_SONNET_MS) {
        attempts.push({ model: tried, error: 'no time left', seconds: 0, costUsd: 0 });
        break;
      }
      const attempt = await deps.read(tried, request, photo, release);
      const read = checkAnswer(attempt, request);
      attempts.push({
        model: attempt.model,
        ...(read.error !== undefined && { error: read.error }),
        seconds: attempt.seconds,
        costUsd: attempt.costUsd,
      });
      if (read.error === undefined) {
        model = attempt.model;
        reading = read.reading;
        if (evidence.link) context.linkRead = attempt.linkRead;
        break;
      }
    }
    if (!reading) {
      throw new CheckError(
        `The evidence couldn’t be read. ${attempts.map((a) => `${a.model}: ${a.error}`).join('. ')}.`,
      );
    }
  }

  return {
    version: 3,
    checkedWith: {
      model,
      prompt: EVIDENCE_PROMPT_VERSION,
      release: release.version,
      list: {
        fingerprint: context.list.fingerprint,
        source: context.list.source,
        date: context.list.date,
      },
      linkRead: context.linkRead,
    },
    reading,
    places: placeRefs(open),
    review: reviewSuggestion(reading, context),
    attempts,
  };
}

/** Claude's reading, when the call worked and the reading holds up, or what's wrong with it. */
function checkAnswer(
  attempt: EvidenceAttempt,
  request: EvidenceRequest,
): { reading: EvidenceReading; error?: undefined } | { reading?: undefined; error: string } {
  if (attempt.error !== undefined) return { error: attempt.error };
  const { reading, problems } = readReading(attempt.answer, request.places);
  if (!reading) return { error: problems.slice(0, 3).join('; ') };
  const there = reading.facts.every((fact) => {
    switch (fact.foundIn) {
      case 'note':
        return request.note !== null && says(request.note, fact.quote);
      case 'page':
        // A PDF has no text here.
        return (
          attempt.linkRead && (attempt.pageText === null || says(attempt.pageText, fact.quote))
        );
      case 'photo':
        // Nothing here can read it.
        return request.hasPhoto;
    }
  });
  if (!there) return { error: 'it quotes words that aren’t where it says they are' };
  return { reading };
}

/** Whether a text has these words in one piece, apart from case, spacing and punctuation. */
function says(text: string, quote: string): boolean {
  const wanted = words(quote);
  return wanted !== '' && ` ${words(text)} `.includes(` ${wanted} `);
}

function words(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Every ingredient database entry on the list. */
export function ingredientsOf(nodes: readonly MatchedIngredient[]): string[] {
  const ids = new Set<string>();
  const walk = (node: MatchedIngredient) => {
    for (const match of node.matches) ids.add(match.ingredientId);
    node.children.forEach(walk);
  };
  nodes.forEach(walk);
  return [...ids];
}

async function loadPhoto(path: string, deps: PreCheckDeps): Promise<LabelPhoto> {
  try {
    return await deps.loadPhoto(path);
  } catch (error) {
    console.error('Loading an evidence photo failed:', nameOf(error));
    throw new CheckError('The evidence photo couldn’t be loaded.');
  }
}

/** The link as the web fetch tool takes it, or null when it can't open it. */
function openable(link: string): string | null {
  return fetchableHost(link) === null ? null : new URL(link).href;
}

function scopeOf(scope: string | null): RequestedScope {
  return scope === 'brand' || scope === 'product_line' ? scope : 'product';
}

function nameOf(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown error';
}
