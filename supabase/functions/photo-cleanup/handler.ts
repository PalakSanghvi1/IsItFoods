/**
 * The photo clean-up function (build plan step 6.1b). Once a day the database's scheduler
 * (pg_cron, through pg_net: request_photo_cleanup in the migration) asks it to delete the label
 * photos kept past their time, and any photo no read points to. Which ones is the database's call
 * (label_photos_to_delete; the times are in docs/architecture.md, "How long label photos are
 * kept"): this only deletes them through the Storage API, which is the only way to remove the files
 * themselves, and then has the database forget their paths (label_photos_deleted), for the photos
 * that are really gone.
 *
 * Nothing in it calls Claude. It's called with a secret of its own in the x-cleanup-secret header,
 * not a shopper's session (verify_jwt is off for it in supabase/config.toml), and does nothing
 * without the right one.
 *
 * Everything that reaches the network comes in through `deps`, so this file runs in Node for the
 * unit tests and in Deno on Supabase (index.ts).
 */

/** Why a photo goes: see label_photos_to_delete. */
export type Reason = 'unconfirmed' | 'dismissed' | 'waiting' | 'published' | 'orphan';

export interface PhotoToDelete {
  path: string;
  reason: Reason;
}

export interface Deps {
  /** The secret the scheduler sends, or null until the function has one. */
  secret: string | null;
  /** label_photos_to_delete(max_rows): the photos to delete now, oldest first. */
  photosToDelete(maxRows: number): Promise<PhotoToDelete[]>;
  /** Deletes the photos from the label-photos bucket, and returns the paths it deleted. */
  deletePhotos(paths: string[]): Promise<string[]>;
  /**
   * label_photos_deleted(paths): forgets each path whose photo is no longer in the bucket, and
   * returns how many it forgot. A photo still there keeps its path, so it's tried again next time.
   */
  forgetDeleted(paths: string[]): Promise<number>;
}

/** Photos per round: the Storage API deletes at most 1,000 at once. */
export const BATCH = 500;
/** Rounds per run, so one run can't go on for ever. What's left waits for the next day. */
export const MAX_BATCHES = 20;

export async function handleCleanup(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== 'POST') return error(405, 'method_not_allowed', 'Use POST.');
  if (!deps.secret) return error(503, 'not_configured', "The clean-up isn't set up yet.");
  if (!(await sameSecret(req.headers.get('x-cleanup-secret') ?? '', deps.secret))) {
    return error(401, 'not_allowed', 'Wrong or missing secret.');
  }

  const deleted: Partial<Record<Reason, number>> = {};
  let forgotten = 0;
  let rounds = 0;
  try {
    while (rounds < MAX_BATCHES) {
      const photos = await deps.photosToDelete(BATCH);
      if (photos.length === 0) break;
      rounds++;
      const paths = photos.map((p) => p.path);
      const gone = new Set(await deps.deletePhotos(paths));
      const forgot = await deps.forgetDeleted(paths);
      forgotten += forgot;
      for (const photo of photos) {
        if (gone.has(photo.path)) deleted[photo.reason] = (deleted[photo.reason] ?? 0) + 1;
      }
      // Nothing deleted and nothing forgotten: the same photos would come back. Try tomorrow.
      if (gone.size === 0 && forgot === 0) {
        console.error('Photo clean-up made no progress on', paths.slice(0, 5));
        return json(500, { error: 'no_progress', deleted, forgotten, rounds });
      }
      if (photos.length < BATCH) break;
    }
  } catch (e) {
    console.error('Photo clean-up failed:', e);
    return json(502, { error: 'cleanup_failed', deleted, forgotten, rounds });
  }
  return json(200, { deleted, forgotten, rounds });
}

/**
 * Whether two secrets are the same, in time that doesn't depend on where they differ: it compares
 * their SHA-256 digests byte by byte, all the way through.
 */
export async function sameSecret(sent: string, secret: string): Promise<boolean> {
  const digest = async (text: string) =>
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  const [a, b] = await Promise.all([digest(sent), digest(secret)]);
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i]! ^ b[i]!;
  return difference === 0;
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
