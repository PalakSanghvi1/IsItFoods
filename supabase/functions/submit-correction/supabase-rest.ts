/**
 * The correction function's calls to Supabase, over its REST APIs:
 * - the claim-check quota, as the signed-in shopper, so their own limits apply
 * - the ingredient database and active rules, the photo, and store_submission, with the service
 *   role, which is the only role that can write suggestions and evidence photos
 *
 * Plain fetch, so it runs in Node (scripts/check-corrections.ts runs it against a local Supabase
 * in CI) and in Deno.
 */
import { PHOTO_BUCKET } from '../_shared/evidence-photos.ts';
import {
  serviceGet,
  serviceGetAll,
  serviceHeaders,
  serviceRpc,
  useShopperQuota,
  verifyShopper,
  type SupabaseEnv,
} from '../_shared/supabase-rest.ts';
import type { Deps, Sources, Stored } from './handler.ts';

export function supabaseDeps(env: SupabaseEnv): Omit<Deps, 'startPreCheck'> {
  const service = serviceHeaders(env.serviceKey);

  const get = <T>(path: string) => serviceGet<T>(env, path);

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
        serviceGetAll<{ comes_from: string[]; uses_all: boolean }>(
          env,
          `/rest/v1/rules?ingredient_id=eq.${id}&status=eq.active&select=comes_from,uses_all&order=id`,
        ),
      ]);
      const entry = entries[0];
      if (!entry) return null;
      // Many rules say the same; each counts once.
      const said = new Map(
        rules.map((r) => [
          JSON.stringify([[...r.comes_from].sort(), r.uses_all]),
          { comesFrom: r.comes_from, ...(r.uses_all && { usesAll: true }) },
        ]),
      );
      return {
        alwaysContains: entry.always_contains,
        mayComeFrom: entry.may_come_from,
        rules: [...said.values()],
        diets: diets.map((d) => ({ id: d.id, excluded: d.excluded, settings: d.diet_settings })),
      };
    },

    async findStored(shopper, requestId): Promise<Stored | null> {
      const answer = await serviceRpc(env, 'stored_submission', { shopper, request_id: requestId });
      if (!answer.ok) throw new Error(`stored_submission: ${answer.code} ${answer.message}`);
      return answer.result as Stored | null;
    },

    useQuota: async (req, requestId) => {
      const used = await useShopperQuota(env, req, 'check_submission', requestId);
      return used.ok ? { ok: true, quota: used.quota, spendId: null } : used;
    },

    async uploadPhoto(path, bytes, mediaType) {
      // Without x-upsert, so Storage refuses a path that has a photo already.
      const res = await fetch(`${env.url}/storage/v1/object/${PHOTO_BUCKET}/${path}`, {
        method: 'POST',
        headers: { ...service, 'Content-Type': mediaType },
        body: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mediaType }),
      });
      if (!res.ok) throw new Error(`Uploading ${path}: HTTP ${res.status} ${await res.text()}`);
    },

    async removePhoto(path) {
      const res = await fetch(`${env.url}/storage/v1/object/${PHOTO_BUCKET}/${path}`, {
        method: 'DELETE',
        headers: service,
      });
      if (res.ok || res.status === 404) return;
      // Not there: Storage says so with HTTP 404, or with 400 and a statusCode of "404".
      const body = await res.text();
      if (res.status === 400 && /"statusCode"\s*:\s*"404"/.test(body)) return;
      throw new Error(`Removing ${path}: HTTP ${res.status} ${body}`);
    },

    storeSubmission: (args) => serviceRpc(env, 'store_submission', { ...args }),
  };
}
