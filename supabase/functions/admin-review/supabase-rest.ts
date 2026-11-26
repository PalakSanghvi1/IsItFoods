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
import type { Deps, DoneRequest, Lookup, SubmissionFacts } from './handler.ts';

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
