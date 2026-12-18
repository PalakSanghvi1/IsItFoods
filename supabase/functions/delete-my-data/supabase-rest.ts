/**
 * The "Delete my data" function's calls to Supabase, over its REST APIs: checking the session, and,
 * with the service role, delete_shopper and the photos it names.
 *
 * Plain fetch, so it runs in Node (scripts/check-delete-my-data.ts runs it against a local Supabase
 * in CI) and in Deno.
 */
import {
  checkSession,
  deletePhotos,
  serviceRpc,
  type SupabaseEnv,
} from '../_shared/supabase-rest.ts';
import type { Deps } from './handler.ts';

export function supabaseDeps(env: SupabaseEnv): Deps {
  return {
    checkSession: (req) => checkSession(env, req),
    deleteShopper: (shopper) => serviceRpc(env, 'delete_shopper', { shopper }),
    deletePhotos: async (bucket, paths) => {
      await deletePhotos(env, bucket, paths);
    },
  };
}
