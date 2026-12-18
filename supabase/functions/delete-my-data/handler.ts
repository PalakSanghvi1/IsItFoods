/**
 * The "Delete my data" function (build plan step 7.2): deletes everything we have from the shopper
 * who asks. Apple counts our automatic sign-in as a guest account, which people must be able to
 * delete in the app (App Review Guideline 5.1.1(v)).
 *
 * The database says what to do and when it's done (delete_shopper): while any of the shopper's photos
 * is in storage it names them, and this deletes them through the Storage API, the only way to remove
 * the files. Once none is left, it deletes the rest in one transaction, the user last. So a run that
 * stops anywhere is finished by running it again, and "deleted" is only ever the database's answer.
 *
 * Who it deletes comes from the session, checked with Supabase Auth, and never from the request: it
 * takes POST and reads nothing else. The answer to a run that finished can get lost, and the app then
 * asks again with the same token, which outlives its user by up to an hour. Supabase Auth says the
 * user is gone, which only happens at the end, so that's an answer of "deleted" too.
 *
 * Everything that reaches the network comes in through `deps`, so this file runs in Node for the
 * unit tests and in Deno on Supabase (index.ts).
 */
import type { RpcResult } from '../_shared/supabase-rest.ts';

/** What delete_shopper answers. */
export type Deletion =
  { deleted: true } | { deleted: false; photos: Readonly<Record<string, string[]>> };

export interface Deps {
  /**
   * Who sent the request, checked with Supabase Auth: the shopper, `deleted` for a good token whose
   * user is already gone, or null without a valid session.
   */
  checkSession(req: Request): Promise<{ id: string } | 'deleted' | null>;
  /**
   * delete_shopper(shopper), with the service role: a Deletion, or the database's error. Throws only
   * when the database can't be reached.
   */
  deleteShopper(shopper: string): Promise<RpcResult>;
  /** Deletes photos from a bucket. One that isn't there is no error. */
  deletePhotos(bucket: string, paths: string[]): Promise<void>;
}

/**
 * Rounds per run: each deletes up to 500 photos from each bucket, the most delete_shopper names at
 * once. More than one only for someone with more photos than that, or one that was arriving.
 */
export const MAX_ROUNDS = 20;

const UNFINISHED = 'Your data isn’t all deleted yet. Try again in a moment.';

export async function handleDeleteMyData(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== 'POST') return error(405, 'method_not_allowed', 'Use POST.');

  try {
    const session = await deps.checkSession(req);
    if (session === null) return error(401, 'not_signed_in', 'Sign in to delete your data.');
    if (session === 'deleted') return done();

    for (let round = 0; round < MAX_ROUNDS; round++) {
      const answer = await deps.deleteShopper(session.id);
      if (!answer.ok) {
        // The owner's account, which is never an install of the app.
        if (answer.code === '42501') return error(403, 'not_allowed', answer.message);
        throw new Error(`delete_shopper: ${answer.code} ${answer.message}`);
      }
      const deletion = answer.result as Deletion;
      if (deletion.deleted) return done();
      for (const [bucket, paths] of Object.entries(deletion.photos)) {
        if (paths.length > 0) await deps.deletePhotos(bucket, paths);
      }
    }
    console.error(`Deleting a shopper’s data: photos left after ${MAX_ROUNDS} rounds`);
  } catch (e) {
    console.error('Deleting a shopper’s data failed:', e);
  }
  return error(502, 'not_finished', UNFINISHED);
}

function done(): Response {
  return json(200, { deleted: true });
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function error(status: number, code: string, message: string): Response {
  return json(status, { error: code, message });
}
