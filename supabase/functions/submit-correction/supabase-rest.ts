/**
 * The correction function's calls to Supabase, over its REST APIs:
 * - the claim-check quota, as the signed-in shopper, so their own limits apply
 * - the ingredient database and active rules, the photo, and store_submission, with the service
 *   role, which is the only role that can write suggestions and evidence photos
 *
 * Plain fetch, so it runs in Node (scripts/check-corrections.ts runs it against a local Supabase
 * in CI) and in Deno.
 */
import {
  serviceHeaders,
  serviceRpc,
  useAiQuota,
  verifyShopper,
  type SupabaseEnv,
} from '../_shared/supabase-rest.ts';
import { PHOTO_BUCKET, type Deps, type Sources, type Stored } from './handler.ts';

export function supabaseDeps(env: SupabaseEnv): Deps {
  const service = serviceHeaders(env.serviceKey);

  async function get<T>(path: string): Promise<T> {
    const res = await fetch(`${env.url}${path}`, { headers: service });
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status} ${await res.text()}`);
    return (await res.json()) as T;
  }

  return {
    verifyShopper: (req) => verifyShopper(env, req),

    async loadSources(ingredientId): Promise<Sources | null> {
      const id = encodeURIComponent(ingredientId);
      const [entries, diets, rules] = await Promise.all([
        get<{ always_contains: string[]; may_come_from: string[] }[]>(
          `/rest/v1/ingredients?id=eq.${id}&select=always_contains,may_come_from`,
        ),
        get<{ id: string; excluded: string[]; diet_settings: { categories: string[] }[] }[]>(
          '/rest/v1/diets?select=id,excluded,diet_settings(categories)&order=position',
        ),
        get<{ comes_from: string[] }[]>(
          `/rest/v1/rules?ingredient_id=eq.${id}&status=eq.active&select=comes_from`,
        ),
      ]);
      const entry = entries[0];
      if (!entry) return null;
      return {
        alwaysContains: entry.always_contains,
        mayComeFrom: entry.may_come_from,
        ruleSources: rules.map((r) => r.comes_from),
        diets: diets.map((d) => ({ id: d.id, excluded: d.excluded, settings: d.diet_settings })),
      };
    },

    async findStored(shopper, requestId): Promise<Stored | null> {
      const rows = await get<{ id: string; status: string; direction: string | null }[]>(
        `/rest/v1/submissions?submitted_by=eq.${encodeURIComponent(shopper)}` +
          `&request_id=eq.${encodeURIComponent(requestId)}&select=id,status,direction`,
      );
      const row = rows[0];
      return row ? { submission_id: row.id, status: row.status, direction: row.direction } : null;
    },

    useQuota: (req) => useAiQuota(env, req, 'check_submission'),

    async uploadPhoto(path, bytes, mediaType) {
      const res = await fetch(`${env.url}/storage/v1/object/${PHOTO_BUCKET}/${path}`, {
        method: 'POST',
        headers: { ...service, 'Content-Type': mediaType, 'x-upsert': 'true' },
        body: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mediaType }),
      });
      if (!res.ok) throw new Error(`Uploading ${path}: HTTP ${res.status} ${await res.text()}`);
    },

    async removePhoto(path) {
      const res = await fetch(`${env.url}/storage/v1/object/${PHOTO_BUCKET}/${path}`, {
        method: 'DELETE',
        headers: service,
      });
      if (!res.ok && res.status !== 404) {
        throw new Error(`Removing ${path}: HTTP ${res.status} ${await res.text()}`);
      }
    },

    storeSubmission: (args) => serviceRpc(env, 'store_submission', { ...args }),
  };
}
