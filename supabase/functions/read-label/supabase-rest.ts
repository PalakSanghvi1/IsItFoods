/**
 * The label-reading function's calls to Supabase, over its REST APIs:
 * - the AI quota, as the signed-in shopper, so their own limits apply, and the daily budget across
 *   all shoppers, with the service role
 * - the photo upload and removal, the read log, looking for a repeat photo (label_read_repeat) and
 *   confirming a read (confirm_label_read), with the service role, which is the only role that can
 *   write them
 *
 * Plain fetch, so it runs in Node (scripts/check-label-reading.ts runs it against a local
 * Supabase in CI) and in Deno.
 */
import {
  serviceHeaders,
  serviceRpc,
  settleAiSpend,
  useAiQuota,
  verifyShopper,
  type SupabaseEnv,
} from '../_shared/supabase-rest.ts';
import { NotLogged, type ConfirmResult, type Deps, type LabelReadLog } from './handler.ts';

export { serviceKeyFrom, type SupabaseEnv } from '../_shared/supabase-rest.ts';

export const PHOTO_BUCKET = 'label-photos';

export function supabaseDeps(
  env: SupabaseEnv,
): Pick<
  Deps,
  | 'useQuota'
  | 'settleQuota'
  | 'uploadPhoto'
  | 'deletePhoto'
  | 'findRepeat'
  | 'logRead'
  | 'verifyShopper'
  | 'confirmRead'
> {
  const service = serviceHeaders(env.serviceKey);

  async function post(path: string, headers: Record<string, string>, body: string | Blob) {
    const res = await fetch(`${env.url}${path}`, { method: 'POST', headers, body });
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status} ${await res.text()}`);
    return res;
  }

  return {
    useQuota: (req) => useAiQuota(env, req, 'read_label'),

    settleQuota: (spendId, costUsd) => settleAiSpend(env, spendId, costUsd),

    async uploadPhoto(path, bytes, mediaType) {
      await post(
        `/storage/v1/object/${PHOTO_BUCKET}/${path}`,
        { ...service, 'Content-Type': mediaType, 'x-upsert': 'false' },
        new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mediaType }),
      );
    },

    async deletePhoto(path) {
      const res = await fetch(`${env.url}/storage/v1/object/${PHOTO_BUCKET}/${path}`, {
        method: 'DELETE',
        headers: service,
      });
      if (!res.ok) throw new Error(`deleting ${path}: HTTP ${res.status} ${await res.text()}`);
    },

    async findRepeat(read) {
      const answer = await serviceRpc(env, 'label_read_repeat', {
        shopper: read.user_id,
        barcode: read.barcode,
        fingerprint: read.fingerprint,
        raw_text: read.raw_text,
        photo_sha256: read.photo_sha256,
      });
      if (!answer.ok) throw new Error(`label_read_repeat: ${answer.code} ${answer.message}`);
      return typeof answer.result === 'string' ? answer.result : null;
    },

    async logRead(row: LabelReadLog) {
      const res = await fetch(`${env.url}/rest/v1/label_reads?select=id`, {
        method: 'POST',
        headers: {
          ...service,
          'Content-Type': 'application/json',
          Prefer: 'return=representation',
        },
        body: JSON.stringify(row),
      });
      if (!res.ok) {
        const text = await res.text();
        let code: unknown = null;
        try {
          code = (JSON.parse(text) as { code?: unknown }).code;
        } catch {
          // A gateway's answer: the row may have been stored.
        }
        const message = `/rest/v1/label_reads: HTTP ${res.status} ${text}`;
        // An error Postgres raised (a SQLSTATE, not a lost connection) undid the insert.
        if (typeof code === 'string' && /^(?!08)[0-9A-Z]{5}$/.test(code)) {
          throw new NotLogged(message);
        }
        throw new Error(message);
      }
      const id = ((await res.json()) as { id?: unknown }[])[0]?.id;
      if (typeof id !== 'string') throw new Error('/rest/v1/label_reads: no id came back');
      return id;
    },

    verifyShopper: (req) => verifyShopper(env, req),

    confirmRead: (readId, shopper): Promise<ConfirmResult> =>
      serviceRpc(env, 'confirm_label_read', { read_id: readId, shopper }),
  };
}
