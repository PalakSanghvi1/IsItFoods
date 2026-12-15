// Checks the photo clean-up function's own code against the real API of a local Supabase: label
// photos past their time (build plan step 6.1b) are deleted from the private bucket through the
// Storage API, the reads and lists that pointed to them forget them, the ones still in use stay,
// running it again does nothing more, and nothing happens without its secret. It runs the
// function's handler in Node rather than the deployed function. CI runs it after
// `npx supabase start`.
//
// Usage:
//   npx supabase status -o env > supabase.env
//   npx tsx --env-file=supabase.env scripts/check-photo-cleanup.ts
//
// It adds photos and reads, and dates them back, with the local service role key and database, so
// never point it at the hosted project.
import process from 'node:process';
import { handleCleanup, type Deps } from '../supabase/functions/photo-cleanup/handler.ts';
import { PHOTO_BUCKET, supabaseDeps } from '../supabase/functions/photo-cleanup/supabase-rest.ts';
import { databaseClient } from './database';

const api = process.env.API_URL;
const publicKey = process.env.ANON_KEY ?? process.env.PUBLISHABLE_KEY;
const serviceKey = process.env.SERVICE_ROLE_KEY ?? process.env.SECRET_KEY;
if (!api || !publicKey || !serviceKey) {
  console.error('Run with the variables from `npx supabase status -o env`.');
  process.exit(1);
}
if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(api)) {
  console.error(`This check only runs against a local Supabase, not ${api}.`);
  process.exit(1);
}

let failures = 0;
function check(ok: boolean, what: string, detail: unknown) {
  console.log(`${ok ? 'ok    ' : 'FAILED'} ${what}`);
  if (!ok) {
    console.log(`       got: ${JSON.stringify(detail)?.slice(0, 2000)}`);
    failures++;
  }
}

const serviceAuth = {
  apikey: serviceKey,
  ...(serviceKey.split('.').length === 3 ? { Authorization: `Bearer ${serviceKey}` } : {}),
};
const SECRET = 'a-long-random-secret-for-the-check';
const deps: Deps = { secret: SECRET, ...supabaseDeps({ url: api, serviceKey }) };
const db = databaseClient();
await db.connect();

// A barcode no other check uses, and a shopper.
const BARCODE = '00036000291469';
const shopper = (
  await db.query<{ id: string }>(
    `insert into auth.users (id, aud, role, is_anonymous)
     values (gen_random_uuid(), 'authenticated', 'authenticated', true) returning id`,
  )
).rows[0]!.id;

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0xff, 0xd9]);
async function upload(name: string) {
  const res = await fetch(`${api}/storage/v1/object/${PHOTO_BUCKET}/${BARCODE}/${name}`, {
    method: 'POST',
    headers: { ...serviceAuth, 'Content-Type': 'image/jpeg', 'x-upsert': 'true' },
    body: new Blob([JPEG], { type: 'image/jpeg' }),
  });
  if (!res.ok) throw new Error(`upload ${name}: HTTP ${res.status} ${await res.text()}`);
}
async function inBucket(name: string): Promise<boolean> {
  const res = await fetch(`${api}/storage/v1/object/${PHOTO_BUCKET}/${BARCODE}/${name}`, {
    headers: serviceAuth,
  });
  await res.arrayBuffer();
  return res.ok;
}

// What each read is, how long ago its photo was taken, and whether it should go.
const reads = [
  { name: 'unconfirmed-new.jpg', age: '2 hours', state: 'unconfirmed', goes: false },
  { name: 'unconfirmed-old.jpg', age: '25 hours', state: 'unconfirmed', goes: true },
  { name: 'dismissed.jpg', age: '3 hours', state: 'dismissed', goes: true },
  { name: 'waiting-new.jpg', age: '100 days', state: 'waiting', goes: false },
  { name: 'waiting-old.jpg', age: '181 days', state: 'waiting', goes: true },
  { name: 'published-new.jpg', age: '200 days', state: 'published', goes: false },
  { name: 'published-old.jpg', age: '400 days', state: 'published', goes: true },
] as const;

for (const read of reads) {
  await upload(read.name);
  await db.query(
    `insert into public.label_reads
       (user_id, barcode, outcome, prompt_version, attempts, cost_usd, raw_text, fingerprint,
        photo_path, photo_sha256, created_at, confirmed_at, published_at, dismissed_at)
     values ($1, $2, 'read', '2', '[]', 0, 'Oats', 'oats', $3, encode(sha256(convert_to($3, 'UTF8')), 'hex'),
       now() - $4::interval,
       case when $5 in ('waiting', 'published') then now() - $4::interval end,
       case when $5 = 'published' then now() - $4::interval end,
       case when $5 = 'dismissed' then now() end)`,
    [shopper, BARCODE, `${BARCODE}/${read.name}`, read.age, read.state],
  );
}
// The old published read's list points to its photo too.
await db.query(
  `with product as (
     insert into public.products (barcode) values ($1) returning id)
   insert into public.ingredient_snapshots (product_id, source, source_date, raw_text, fingerprint, photo_path)
   select id, 'label_photo', current_date - 400, 'Oats', 'oats', $2 from product`,
  [BARCODE, `${BARCODE}/published-old.jpg`],
);
// A photo left by a read whose log failed, two days ago, and one a read is logging right now.
await upload('orphan-old.jpg');
await upload('orphan-new.jpg');
await db.query(
  `update storage.objects set created_at = now() - interval '2 days'
   where bucket_id = $1 and name = $2`,
  [PHOTO_BUCKET, `${BARCODE}/orphan-old.jpg`],
);

const run = (secret: string | null = SECRET) =>
  handleCleanup(
    new Request(`${api}/functions/v1/photo-cleanup`, {
      method: 'POST',
      headers: secret === null ? {} : { 'x-cleanup-secret': secret },
    }),
    deps,
  );

const refused = await run('a guess');
check(refused.status === 401, 'without the right secret, it does nothing', refused.status);
check(await inBucket('unconfirmed-old.jpg'), 'and the photos are all still there', null);

const first = await run();
const answer = (await first.json()) as { deleted?: Record<string, number>; forgotten?: number };
check(first.status === 200, 'with it, the clean-up runs', answer);
check(
  (answer.deleted?.unconfirmed ?? 0) >= 1 &&
    (answer.deleted?.dismissed ?? 0) >= 1 &&
    (answer.deleted?.waiting ?? 0) >= 1 &&
    (answer.deleted?.published ?? 0) >= 1 &&
    (answer.deleted?.orphan ?? 0) >= 1,
  'and says how many of each kind it deleted',
  answer,
);

for (const read of reads) {
  const there = await inBucket(read.name);
  check(there !== read.goes, `${read.state}, ${read.age} old: ${read.goes ? 'deleted' : 'kept'}`, {
    there,
  });
}
check(!(await inBucket('orphan-old.jpg')), 'a photo nothing points to, after a day: deleted', null);
check(await inBucket('orphan-new.jpg'), 'one a read may still be logging: kept', null);

const pointers = await db.query<{ photo_path: string | null; deleted: boolean; name: string }>(
  `select r.photo_path, r.photo_deleted_at is not null as deleted,
     split_part(coalesce(r.photo_path, ''), '/', 2) as name
   from public.label_reads r where r.barcode = $1 order by r.created_at`,
  [BARCODE],
);
const forgotten = pointers.rows.filter((r) => r.photo_path === null && r.deleted).length;
check(
  forgotten === reads.filter((r) => r.goes).length,
  'each deleted photo’s read forgets it, and records when',
  pointers.rows,
);
const list = await db.query<{ photo_path: string | null }>(
  `select s.photo_path from public.ingredient_snapshots s
   join public.products p on p.id = s.product_id where p.barcode = $1`,
  [BARCODE],
);
check(list.rows[0]?.photo_path === null, 'and so does the list that showed it', list.rows);

const again = (await (await run()).json()) as { deleted?: Record<string, number> };
check(
  Object.keys(again.deleted ?? {}).length === 0,
  'running it again deletes nothing more',
  again,
);

// The unconfirmed photo kept is still the shopper's to confirm.
const keep = await db.query<{ n: number }>(
  `select count(*)::integer as n from public.label_reads
   where barcode = $1 and photo_path is not null`,
  [BARCODE],
);
check(
  keep.rows[0]?.n === reads.filter((r) => !r.goes).length,
  'the reads still in use keep their photos',
  keep.rows,
);

// Gone again, so the checks after this one find only their own.
const left = await fetch(`${api}/storage/v1/object/${PHOTO_BUCKET}`, {
  method: 'DELETE',
  headers: { ...serviceAuth, 'Content-Type': 'application/json' },
  body: JSON.stringify({
    prefixes: [...reads.map((r) => r.name), 'orphan-new.jpg'].map((n) => `${BARCODE}/${n}`),
  }),
});
await left.arrayBuffer();
await db.query('delete from public.label_reads where barcode = $1', [BARCODE]);
await db.query('delete from public.products where barcode = $1', [BARCODE]);
await db.query('delete from auth.users where id = $1', [shopper]);
await db.end();

if (failures > 0) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log('\nAll photo clean-up checks passed.');
