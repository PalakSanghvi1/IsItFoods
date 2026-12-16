/**
 * The pre-check's calls to Supabase, over its REST APIs, with the service role: taking a
 * suggestion, the published ingredient database, the active rules, the evidence photo, storing
 * the result, and reserving a run from the daily AI budget.
 *
 * Plain fetch, so it runs in Node (scripts/check-corrections.ts runs it against a local Supabase
 * in CI) and in Deno.
 */
import {
  readRelease,
  RELEASE_FORMAT,
  type KnowledgeBaseRelease,
} from '../../../packages/engine/src/release/release.ts';
import type {
  EvidenceKind,
  RuleScope,
  SourceRule,
} from '../../../packages/engine/src/rules/rules.ts';
import { base64 } from './base64.ts';
import type { LabelPhoto } from './claude-label-reader.ts';
import { PHOTO_BUCKET } from './evidence-photos.ts';
import type { Budget, ClaimedSubmission, PreCheckDeps } from './pre-check.ts';
import {
  reserveAiBudget,
  serviceGet,
  serviceGetAll,
  serviceHeaders,
  serviceRpc,
  settleAiSpend,
  type SupabaseEnv,
} from './supabase-rest.ts';

/** The budget couldn't be checked: the call failed, or the database answered something else. */
export class BudgetUnchecked extends Error {
  override name = 'BudgetUnchecked';
}

/**
 * The daily AI budget for a pre-check that reserves when its run starts: null only when the budget
 * says no, and BudgetUnchecked when it couldn't be checked, which the pre-check records as a
 * failure to check again rather than as a spent budget.
 */
export function budgetRest(env: SupabaseEnv, action: string): Budget {
  return {
    async reserve() {
      const reserved = await reserveAiBudget(env, action);
      if (reserved.ok) return reserved.spendId;
      if (reserved.refused) return null;
      throw new BudgetUnchecked(`reserve_ai_budget: HTTP ${reserved.response.status}`);
    },
    settle: (spendId, cost) => settleAiSpend(env, spendId, cost),
  };
}

const MEDIA_TYPES: Record<string, LabelPhoto['mediaType']> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

export interface RuleRow {
  id: string;
  scope: RuleScope;
  scope_id: string;
  market: string;
  ingredient_id: string;
  within_ingredient_id: string | null;
  comes_from: string[];
  uses_all: boolean;
  evidence_kind: EvidenceKind;
  evidence_date: string;
  rule_labels: { barcode: string; fingerprint: string }[];
}

export const RULE_COLUMNS =
  'id,scope,scope_id,market,ingredient_id,within_ingredient_id,comes_from,uses_all,' +
  'evidence_kind,evidence_date,rule_labels(barcode,fingerprint)';

/** A rule as the engine judges with it. */
export function sourceRule(r: RuleRow): SourceRule {
  return {
    id: r.id,
    scope: r.scope,
    scopeId: r.scope_id,
    market: r.market,
    ingredient: r.ingredient_id,
    ...(r.within_ingredient_id !== null && { within: r.within_ingredient_id }),
    comesFrom: r.comes_from,
    ...(r.uses_all && { usesAll: true }),
    verifiedLabels: r.rule_labels.map((l) => ({ product: l.barcode, fingerprint: l.fingerprint })),
    evidence: { kind: r.evidence_kind, date: r.evidence_date },
  };
}

/**
 * `again` is the owner checking a suggestion again (step 5.4), through functions of its own, which
 * check that they are the owner.
 */
export function preCheckRest(
  env: SupabaseEnv,
  again?: { reviewer: string },
): Pick<PreCheckDeps, 'claim' | 'loadRelease' | 'loadRules' | 'loadPhoto' | 'store'> {
  const claimWith = again ? 'claim_submission_recheck' : 'claim_submission_check';
  const storeWith = again ? 'store_submission_recheck' : 'store_submission_check';
  return {
    async claim(submissionId) {
      const answer = await serviceRpc(env, claimWith, { submission: submissionId, ...again });
      if (!answer.ok) throw new Error(`${claimWith}: ${answer.code ?? answer.message}`);
      return answer.result as ClaimedSubmission | null;
    },

    async loadRelease(): Promise<KnowledgeBaseRelease> {
      const rows = await serviceGet<{ release: unknown }[]>(
        env,
        `/rest/v1/knowledge_base_releases?format=eq.${RELEASE_FORMAT}` +
          '&select=release&order=published_at.desc&limit=1',
      );
      const { release, problems } = readRelease(rows[0]?.release);
      if (!release) throw new Error(`The published release: ${problems[0] ?? 'none'}`);
      return release;
    },

    async loadRules(ingredients): Promise<SourceRule[]> {
      if (ingredients.length === 0) return [];
      const ids = ingredients.map(encodeURIComponent).join(',');
      const rows = await serviceGetAll<RuleRow>(
        env,
        `/rest/v1/rules?ingredient_id=in.(${ids})&status=eq.active&order=id&select=${RULE_COLUMNS}`,
      );
      return rows.map(sourceRule);
    },

    async loadPhoto(path): Promise<LabelPhoto> {
      const mediaType = MEDIA_TYPES[path.split('.').at(-1) ?? ''];
      if (!mediaType) throw new Error('Not a photo we take');
      const res = await fetch(`${env.url}/storage/v1/object/${PHOTO_BUCKET}/${path}`, {
        headers: serviceHeaders(env.serviceKey),
      });
      if (!res.ok) throw new Error(`Loading the photo: HTTP ${res.status}`);
      return { data: base64(new Uint8Array(await res.arrayBuffer())), mediaType };
    },

    async store(submissionId, attempt, result, error) {
      const answer = await serviceRpc(env, storeWith, {
        submission: submissionId,
        attempt,
        result,
        error,
      });
      if (!answer.ok) throw new Error(`${storeWith}: ${answer.code ?? answer.message}`);
      return answer.result === true;
    },
  };
}
