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

  /**
   * Every row, a page at a time: PostgREST answers at most its max-rows (1,000 on Supabase) at
   * once, and a rule left out could be the one that makes a claim need evidence. Pages until it
   * has the total that Content-Range gives, or an empty page if it gives none.
   */
  async function getAll<T>(path: string): Promise<T[]> {
    const rows: T[] = [];
    for (;;) {
      const res = await fetch(`${env.url}${path}&offset=${rows.length}`, {
        headers: { ...service, Prefer: 'count=exact' },
      });
      if (!res.ok) throw new Error(`${path}: HTTP ${res.status} ${await res.text()}`);
      const page = (await res.json()) as T[];
      rows.push(...page);
      const total = Number(res.headers.get('Content-Range')?.split('/')[1] ?? Number.NaN);
      if (page.length === 0 || rows.length >= total) return rows;
    }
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
        getAll<{ comes_from: string[] }>(
          `/rest/v1/rules?ingredient_id=eq.${id}&status=eq.active&select=comes_from&order=id`,
        ),
      ]);
      const entry = entries[0];
      if (!entry) return null;
      // Many rules share their sources; each set counts once.
      const ruleSources = new Map(
        rules.map((r) => [[...r.comes_from].sort().join(','), r.comes_from]),
      );
      return {
        alwaysContains: entry.always_contains,
        mayComeFrom: entry.may_come_from,
        ruleSources: [...ruleSources.values()],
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
      // Without x-upsert, so a photo already there is never replaced.
      const res = await fetch(`${env.url}/storage/v1/object/${PHOTO_BUCKET}/${path}`, {
        method: 'POST',
        headers: { ...service, 'Content-Type': mediaType },
        body: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mediaType }),
      });
      if (res.ok) return 'stored';
      const body = await res.text();
      // Storage says so with HTTP 409, or with 400 and a statusCode of "409" in older versions.
      if (res.status === 409 || (res.status === 400 && /"statusCode"\s*:\s*"409"/.test(body))) {
        return 'exists';
      }
      throw new Error(`Uploading ${path}: HTTP ${res.status} ${body}`);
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
