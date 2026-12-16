/**
 * The admin function's calls to Supabase, over its REST APIs:
 * - is_admin() and the quota as the caller, with their own session
 * - the suggestion, the product, the rules and the release, and the functions that make a rule count
 *   and send rules to phones, with the service role
 *
 * Plain fetch, so it runs in Node (scripts/check-admin.ts runs it against a local Supabase in CI)
 * and in Deno.
 */
import { preCheckRest, RULE_COLUMNS, sourceRule, type RuleRow } from '../_shared/pre-check-rest.ts';
import {
  rpcAsCaller,
  serviceGet,
  serviceGetAll,
  serviceRpc,
  settleAiSpend,
  useAiQuota,
  verifyShopper,
  type SupabaseEnv,
} from '../_shared/supabase-rest.ts';
import type { EvidenceKind } from '../../../packages/engine/src/rules/rules.ts';
import type { DraftRow, ProductFacts, StoredBrandRule } from './brand-rules.ts';
import type { Deps, DoneRequest, Lookup, SubmissionFacts } from './handler.ts';

/** A brand rule as PostgREST answers it, with its evidence and exceptions. */
interface BrandRuleRow {
  id: string;
  name: string;
  status: StoredBrandRule['status'];
  brand_texts: string[];
  brand_owners: string[];
  market: string;
  ingredient_id: string;
  within_ingredient_id: string | null;
  comes_from: string[];
  uses_all: boolean;
  evidence_kind: EvidenceKind;
  evidence_date: string;
  evidence: { link: string | null; note: string | null } | null;
}

interface ExceptionRow {
  id: string;
  barcode: string | null;
  words: string | null;
}

export function supabaseDeps(env: SupabaseEnv): Omit<Deps, 'checkAgain' | 'now'> {
  const { loadRelease, loadRules } = preCheckRest(env);

  const call = async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
    const answer = await serviceRpc(env, name, args);
    if (!answer.ok) throw new Error(`${name}: ${answer.code ?? answer.message}`);
    return answer.result as T;
  };
  const loadProduct = (barcode: string) => call<Lookup>('lookup_product', { barcode });

  return {
    verifyCaller: (req) => verifyShopper(env, req),
    isAdmin: async (req) => (await rpcAsCaller(env, req, 'is_admin')) === true,

    async loadSubmission(id): Promise<SubmissionFacts | null> {
      const rows = await serviceGet<Omit<SubmissionFacts, 'lookup'>[]>(
        env,
        `/rest/v1/submissions?id=eq.${id}&select=barcode,label_fingerprint,evidence_id,` +
          'evidence!submissions_evidence_id_fkey(file_path,link,note)',
      );
      const row = rows[0];
      if (!row) return null;
      return { ...row, lookup: row.barcode === null ? null : await loadProduct(row.barcode) };
    },

    loadProduct,

    async loadRule(id) {
      const rows = await serviceGet<RuleRow[]>(
        env,
        `/rest/v1/rules?id=eq.${id}&status=eq.active&select=${RULE_COLUMNS}`,
      );
      return rows[0] ? sourceRule(rows[0]) : null;
    },

    loadRelease,
    loadRules,
    rulesState: (ingredients) => call<string>('rules_state', { ingredients }),

    async loadActiveRules() {
      const rows = await serviceGetAll<RuleRow>(
        env,
        `/rest/v1/rules?status=eq.active&order=id&select=${RULE_COLUMNS}`,
      );
      return rows.map(sourceRule);
    },

    approve: (args) => serviceRpc(env, 'approve_submission', args),
    addRule: (args) => serviceRpc(env, 'add_rule', args),
    recheckRule: (args) => serviceRpc(env, 'recheck_rule', args),
    publishRules: (args) => serviceRpc(env, 'publish_rules', args),

    async loadBrandRule(id): Promise<StoredBrandRule | null> {
      const rows = await serviceGet<BrandRuleRow[]>(
        env,
        `/rest/v1/brand_rules?id=eq.${id}&select=id,name,status,brand_texts,brand_owners,market,` +
          'ingredient_id,within_ingredient_id,comes_from,uses_all,evidence_kind,evidence_date,' +
          'evidence(link,note)',
      );
      const row = rows[0];
      if (!row) return null;
      // Every one, a page at a time: the API answers at most 1,000 rows to a request, and a brand rule
      // can leave out more products than that.
      const exceptions = await serviceGetAll<ExceptionRow>(
        env,
        `/rest/v1/brand_rule_exceptions?brand_rule_id=eq.${id}&order=id&select=id,barcode,words`,
      );
      return {
        id: row.id,
        name: row.name,
        status: row.status,
        rule: {
          brandTexts: row.brand_texts,
          brandOwners: row.brand_owners,
          market: row.market,
          ingredient: row.ingredient_id,
          ...(row.within_ingredient_id !== null && { within: row.within_ingredient_id }),
          comesFrom: row.comes_from,
          ...(row.uses_all && { usesAll: true }),
          evidence: { kind: row.evidence_kind, date: row.evidence_date },
          exceptions: exceptions.map((x) =>
            x.barcode !== null ? { barcode: x.barcode } : { words: x.words ?? '' },
          ),
        },
        evidence: {
          kind: row.evidence_kind,
          date: row.evidence_date,
          link: row.evidence?.link ?? null,
          note: row.evidence?.note ?? null,
        },
        exceptionIds: exceptions.map((x) => x.id),
      };
    },

    loadBrandProducts: (barcodes, withLists) =>
      call<ProductFacts[]>('brand_product_facts', { barcodes, with_lists: withLists }),

    loadDrafts: (brandRuleId) =>
      serviceGetAll<DraftRow>(
        env,
        `/rest/v1/brand_rule_drafts?brand_rule_id=eq.${brandRuleId}&order=barcode` +
          '&select=rule_id,barcode,key',
      ),

    async loadMembers(brandRuleId) {
      const rows = await serviceGetAll<{ id: string; scope_id: string }>(
        env,
        `/rest/v1/rules?brand_rule_id=eq.${brandRuleId}&status=eq.active&order=id&select=id,scope_id`,
      );
      return rows.map((r) => ({ id: r.id, barcode: r.scope_id }));
    },

    async loadMembership(ruleId) {
      const rows = await serviceGet<{ brand_rule_id: string | null }[]>(
        env,
        `/rest/v1/rules?id=eq.${ruleId}&select=brand_rule_id`,
      );
      return rows[0]?.brand_rule_id ?? null;
    },

    storeBrandRule: (args) => serviceRpc(env, 'store_brand_rule', args),
    storeMembers: (args) => serviceRpc(env, 'store_brand_rule_members', args),
    activateMembers: (args) => serviceRpc(env, 'activate_brand_rule_members', args),
    addException: (args) => serviceRpc(env, 'add_brand_rule_exception', args),
    recheckMember: (args) => serviceRpc(env, 'recheck_member', args),

    async findDone(requestId): Promise<DoneRequest | null> {
      const rows = await serviceGet<
        (Omit<DoneRequest, 'rule_ids'> & { rule_ids: string[] | null })[]
      >(
        env,
        `/rest/v1/admin_actions?request_id=eq.${requestId}` +
          '&select=action,submission_id,rule_id,rule_ids:details->rule_ids',
      );
      return rows[0] ? { ...rows[0], rule_ids: rows[0].rule_ids ?? [] } : null;
    },

    useQuota: (req) => useAiQuota(env, req, 'check_again'),
    settleQuota: (spendId, costUsd) => settleAiSpend(env, spendId, costUsd),
  };
}
