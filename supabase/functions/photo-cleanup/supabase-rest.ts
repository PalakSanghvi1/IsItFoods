/**
 * The photo clean-up function's calls to Supabase, over its REST APIs, with the service role: the
 * database's list of photos to delete and its record of them, and deleting the photos through the
 * Storage API.
 *
 * Plain fetch, so it runs in Node (scripts/check-photo-cleanup.ts runs it against a local Supabase
 * in CI) and in Deno.
 */
import { serviceHeaders, serviceRpc, type SupabaseEnv } from '../_shared/supabase-rest.ts';
import type { Deps, PhotoToDelete } from './handler.ts';

export { serviceKeyFrom, type SupabaseEnv } from '../_shared/supabase-rest.ts';

export const PHOTO_BUCKET = 'label-photos';

export function supabaseDeps(
  env: SupabaseEnv,
): Pick<Deps, 'photosToDelete' | 'deletePhotos' | 'forgetDeleted'> {
  return {
    async photosToDelete(maxRows) {
      const answer = await serviceRpc(env, 'label_photos_to_delete', { max_rows: maxRows });
      if (!answer.ok) throw new Error(`label_photos_to_delete: ${answer.code} ${answer.message}`);
      return answer.result as PhotoToDelete[];
    },

    async deletePhotos(paths) {
      // Answers with the objects it deleted. A path that isn't there is left out, not an error.
      const res = await fetch(`${env.url}/storage/v1/object/${PHOTO_BUCKET}`, {
        method: 'DELETE',
        headers: { ...serviceHeaders(env.serviceKey), 'Content-Type': 'application/json' },
        body: JSON.stringify({ prefixes: paths }),
      });
      if (!res.ok) throw new Error(`deleting photos: HTTP ${res.status} ${await res.text()}`);
      const objects = (await res.json()) as { name?: unknown }[];
      return objects.flatMap((o) => (typeof o.name === 'string' ? [o.name] : []));
    },

    async forgetDeleted(paths) {
      const answer = await serviceRpc(env, 'label_photos_deleted', { paths });
      if (!answer.ok) throw new Error(`label_photos_deleted: ${answer.code} ${answer.message}`);
      return Number(answer.result);
    },
  };
}
