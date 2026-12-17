// Checks "Delete my data" (build plan step 7.2) end to end against the real API of a local Supabase:
// the app's own client (apps/mobile/src/api) asks, the function's handler runs in Node rather than the
// deployed function, and Supabase Auth, Storage and the database are real. One shopper's photos,
// suggestions, label reads and sign-in go, and another's stay. A run that stops partway is finished by
// the next, an answer that got lost is "deleted" when asked again, a photo arriving at that very moment
// doesn't stay behind, and neither the owner's account nor someone without a session is deleted.
// CI runs it after check-knowledge-base.ts, which publishes the ingredient database.
//
// Usage:
//   npx supabase status -o env > supabase.env
//   npx tsx --env-file=supabase.env scripts/check-delete-my-data.ts
//
// It makes and deletes accounts, so never point it at the hosted project.
import process from 'node:process';
import { isDeepStrictEqual } from 'node:util';
import { Api, type Session } from '../apps/mobile/src/api/supabase.ts';
import { labelFingerprint } from '../packages/engine/src/index.ts';
import { handleDeleteMyData, type Deps } from '../supabase/functions/delete-my-data/handler.ts';
import { supabaseDeps } from '../supabase/functions/delete-my-data/supabase-rest.ts';
import { handleSubmitCorrection } from '../supabase/functions/submit-correction/handler.ts';
import { supabaseDeps as submitDeps } from '../supabase/functions/submit-correction/supabase-rest.ts';
import { TINY_JPEG } from '../supabase/functions/submit-correction/test-images.ts';
import { databaseClient } from './database';

const url = process.env.API_URL;
const publicKey = process.env.ANON_KEY ?? process.env.PUBLISHABLE_KEY;
const serviceKey = process.env.SERVICE_ROLE_KEY ?? process.env.SECRET_KEY;
if (!url || !publicKey || !serviceKey) {
  console.error('Run with the variables from `npx supabase status -o env`.');
  process.exit(1);
}
if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url)) {
  console.error(`This check only runs against a local Supabase, not ${url}.`);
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

const env = { url, serviceKey, anonKey: publicKey };
const real = supabaseDeps(env);
const db = databaseClient();
await db.connect();

const BARCODE = '041303006054';
const STORED = '00041303006054';
const LIST = 'Wheat flour, cheese (milk, cultures, salt, enzymes), whey.';
const SHOWN = labelFingerprint(LIST);
const product = (
  await db.query<{ id: string }>(
    `insert into public.products (barcode, name) values ($1, 'Test crisps') returning id`,
    [STORED],
  )
).rows[0]!.id;
await db.query(
  `insert into public.ingredient_snapshots (product_id, source, source_date, raw_text, fingerprint)
   values ($1, 'usda', '2026-04-01', $2, $3)`,
  [product, LIST, SHOWN],
);

/** An install of the app: its client, with the session it keeps on the phone. */
interface Phone {
  api: Api;
  id: string;
  saved: () => Session | null;
  /** What the function runs with on its next requests, to make it fail. */
  deps: Deps;
  /** Loses the function's next answer on its way to the phone. */
  loseNextAnswer: () => void;
}

async function install(): Promise<Phone> {
  let session: Session | null = null;
  let lose = false;
  const phone = {
    deps: real,
    saved: () => session,
    loseNextAnswer: () => {
      lose = true;
    },
  } as Phone;
  phone.api = new Api({
    url: url!,
    key: publicKey!,
    store: {
      load: async () => session,
      save: async (next) => {
        session = next;
      },
      clear: async () => {
        session = null;
      },
    },
    fetch: async (input, init) => {
      if (!String(input).endsWith('/functions/v1/delete-my-data')) return fetch(input, init);
      const res = await handleDeleteMyData(new Request(String(input), init), phone.deps);
      if (lose) {
        lose = false;
        throw new TypeError('fetch failed');
      }
      return res;
    },
  });
  await phone.api.signIn();
  phone.id = (await phone.api.shopperId())!;
  return phone;
}

async function inStorage(bucket: string, path: string): Promise<boolean> {
  const { rows } = await db.query<{ n: number }>(
    'select count(*)::integer as n from storage.objects where bucket_id = $1 and name = $2',
    [bucket, path],
  );
  const res = await fetch(`${url}/storage/v1/object/${bucket}/${path}`, { headers: serviceAuth });
  await res.arrayBuffer();
  if (res.ok !== rows[0]!.n > 0) throw new Error(`${path}: its row and its file don't agree`);
  return res.ok;
}
const serviceAuth = {
  apikey: serviceKey,
  ...(serviceKey.split('.').length === 3 ? { Authorization: `Bearer ${serviceKey}` } : {}),
};
const JPEG = new Blob([TINY_JPEG as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' });
async function upload(bucket: string, path: string) {
  const res = await fetch(`${url}/storage/v1/object/${bucket}/${path}`, {
    method: 'POST',
    headers: { ...serviceAuth, 'Content-Type': 'image/jpeg' },
    body: JPEG,
  });
  if (!res.ok) throw new Error(`upload ${path}: HTTP ${res.status} ${await res.text()}`);
}

/** A suggestion with a photo, a link and a note, through the function the app calls. */
async function suggest(phone: Phone, deps: Partial<ReturnType<typeof submitDeps>> = {}) {
  const form = new FormData();
  for (const [name, value] of Object.entries({
    request_id: crypto.randomUUID(),
    barcode: BARCODE,
    label_fingerprint: SHOWN,
    scope: 'product',
    ingredient: 'whey',
    comes_from: 'fermentation_additive',
    link: 'https://example.com/reply',
    note: `A reply to ${phone.id}.`,
  })) {
    form.set(name, value);
  }
  form.set('photo', JPEG);
  const res = await handleSubmitCorrection(
    new Request(`${url}/functions/v1/submit-correction`, {
      method: 'POST',
      headers: { apikey: publicKey!, Authorization: `Bearer ${phone.saved()!.accessToken}` },
      body: form,
    }),
    { ...submitDeps(env), startPreCheck: () => {}, ...deps },
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** A label photo of theirs: waiting, or published as the product's list. */
async function labelPhoto(phone: Phone, published: boolean): Promise<string> {
  const path = `${STORED}/${crypto.randomUUID()}.jpg`;
  await upload('label-photos', path);
  await db.query(
    `insert into public.label_reads
       (user_id, barcode, outcome, prompt_version, attempts, cost_usd, raw_text, fingerprint,
        photo_path, photo_sha256, confirmed_at, published_at)
     values ($1, $2, 'read', '2', '[]', 0, 'Oats', 'oats', $3,
       encode(sha256(convert_to($3, 'UTF8')), 'hex'), now(), case when $4::boolean then now() end)`,
    [phone.id, STORED, path, published],
  );
  if (published) {
    await db.query(
      `insert into public.ingredient_snapshots
         (product_id, source, source_date, raw_text, fingerprint, photo_path)
       values ($1, 'label_photo', '2025-01-01', 'Oats', 'oats', $2)`,
      [product, path],
    );
  }
  return path;
}

async function photosOf(phone: Phone): Promise<string[]> {
  const { rows } = await db.query<{ name: string }>(
    `select name from storage.objects
     where bucket_id = 'evidence-photos' and name like $1 || '/%' order by name`,
    [phone.id],
  );
  return rows.map((r) => r.name);
}

/** Every row with the shopper's id in it, in any column, by table: all of ours, and Auth's. */
async function rowsWith(id: string): Promise<Record<string, string[]>> {
  const tables = await db.query<{ t: string }>(
    `select c.oid::regclass::text as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where c.relkind = 'r' and (n.nspname = 'public' or c.oid::regclass::text in ('auth.users',
       'auth.identities', 'auth.sessions', 'auth.refresh_tokens', 'auth.audit_log_entries',
       'storage.objects')) order by 1`,
  );
  const found: Record<string, string[]> = {};
  for (const { t } of tables.rows) {
    const { rows } = await db.query<{ line: string }>(
      `select x::text as line from ${t} x where x::text like '%' || $1 || '%' order by 1`,
      [id],
    );
    if (rows.length > 0) found[t] = rows.map((r) => r.line);
  }
  return found;
}

// 1. Two shoppers, each with two suggestions, a label photo waiting and one published.

const leaving = await install();
const staying = await install();
const photos = new Map<Phone, { labels: string[]; evidence: string[] }>();
for (const phone of [leaving, staying]) {
  for (let i = 0; i < 2; i++) {
    const sent = await suggest(phone);
    if (sent.status !== 200) throw new Error(`Sending failed: ${JSON.stringify(sent)}`);
  }
  const labels = [await labelPhoto(phone, false), await labelPhoto(phone, true)];
  photos.set(phone, { labels, evidence: await photosOf(phone) });
}
// And a photo of a try that died before its suggestion was stored.
const leftBehind = `${leaving.id}/${crypto.randomUUID()}/${crypto.randomUUID()}.jpg`;
await upload('evidence-photos', leftBehind);
const theirs = photos.get(leaving)!;
const others = photos.get(staying)!;
check(
  theirs.evidence.length === 2 && others.evidence.length === 2,
  'two shoppers have sent suggestions with photos',
  { theirs, others },
);
const before = await rowsWith(staying.id);
check(
  ['auth.users', 'public.evidence', 'public.label_reads', 'public.submissions'].every(
    (t) => t in before || t.replace('public.', '') in before,
  ),
  'and are in each table they should be',
  Object.keys(before),
);

// 2. Nobody without a session, and not the owner.

const ask = (headers: Record<string, string>) =>
  handleDeleteMyData(
    new Request(`${url}/functions/v1/delete-my-data`, {
      method: 'POST',
      headers: { apikey: publicKey, ...headers },
    }),
    real,
  );
check((await ask({})).status === 401, 'without a session, nothing is deleted', null);
const [head, body] = leaving.saved()!.accessToken.split('.');
check(
  (await ask({ Authorization: `Bearer ${head}.${body}.AAAA` })).status === 401,
  'nor with a token whose signature is wrong',
  null,
);

const signUp = await fetch(`${url}/auth/v1/signup`, {
  method: 'POST',
  headers: { apikey: publicKey, 'Content-Type': 'application/json' },
  body: JSON.stringify({
    email: `${crypto.randomUUID()}@example.com`,
    password: crypto.randomUUID(),
  }),
});
const owner = (await signUp.json()) as { access_token: string; user: { id: string } };
await db.query('insert into public.admins (user_id) values ($1)', [owner.user.id]);
const refused = await ask({ Authorization: `Bearer ${owner.access_token}` });
check(
  refused.status === 403 && 'auth.users' in (await rowsWith(owner.user.id)),
  'the owner’s account is refused, and is still there',
  refused.status,
);

// 3. A run that stops partway, and the next one.

const oldToken = leaving.saved()!.accessToken;
leaving.deps = {
  ...real,
  deletePhotos: async (bucket, paths) => {
    if (bucket === 'evidence-photos') throw new Error('Storage stopped answering');
    await real.deletePhotos(bucket, paths);
  },
};
const stopped = await leaving.api.deleteShopper(leaving.id).then(
  () => null,
  (e: { kind?: string; status?: number }) => e,
);
check(
  stopped?.kind === 'server' && stopped.status === 502,
  'a run that stops partway isn’t “deleted”',
  stopped,
);
check(
  !(await inStorage('label-photos', theirs.labels[0]!)) &&
    (await photosOf(leaving)).length === 3 &&
    'auth.users' in (await rowsWith(leaving.id)) &&
    leaving.saved()?.accessToken === oldToken,
  'what it got to is gone, the rest is there, and the phone is still signed in',
  await rowsWith(leaving.id),
);

leaving.deps = real;
check(
  (await leaving.api.deleteShopper(leaving.id)) === 'deleted',
  'trying again finishes it',
  null,
);
check(
  isDeepStrictEqual(await rowsWith(leaving.id), {}),
  'their ID is in no table, in any column: not ours, not Auth’s, not Storage’s',
  await rowsWith(leaving.id),
);
const gone = [
  ...theirs.labels.map((p) => ['label-photos', p] as const),
  ...[...theirs.evidence, leftBehind].map((p) => ['evidence-photos', p] as const),
];
const still = [];
for (const [bucket, path] of gone) if (await inStorage(bucket, path)) still.push(path);
check(still.length === 0, 'and every photo of theirs is gone from storage', still);

// 4. Another shopper's, and what everyone uses.

check(
  isDeepStrictEqual(await rowsWith(staying.id), before),
  'everything of the other shopper’s is as it was',
  { before, after: await rowsWith(staying.id) },
);
const kept = [];
for (const path of others.labels) kept.push(await inStorage('label-photos', path));
for (const path of others.evidence) kept.push(await inStorage('evidence-photos', path));
check(kept.length === 4 && kept.every(Boolean), 'and their photos are all there', kept);
const lists = await db.query<{ photo_path: string | null }>(
  `select photo_path from public.ingredient_snapshots
   where product_id = $1 and source = 'label_photo' order by photo_path nulls first`,
  [product],
);
check(
  isDeepStrictEqual(
    lists.rows.map((r) => r.photo_path),
    [null, others.labels[1]],
  ),
  'both published lists stay, the first without its photo',
  lists.rows,
);

// 5. The old token, which works for up to an hour, and the phone's new sign-in.

const late = await ask({ Authorization: `Bearer ${oldToken}` });
check(
  late.status === 200 && isDeepStrictEqual(await late.json(), { deleted: true }),
  'with the old token, it’s deleted already',
  late.status,
);
const quota = await fetch(`${url}/rest/v1/rpc/use_ai_quota`, {
  method: 'POST',
  headers: {
    apikey: publicKey,
    Authorization: `Bearer ${oldToken}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ action: 'read_label' }),
});
check(!quota.ok, 'which can’t send anything more to Claude', await quota.text());
check(leaving.saved() === null, 'the phone has forgotten the old session', leaving.saved());
await leaving.api.rpc('lookup_product', { barcode: STORED });
const next = await leaving.api.shopperId();
check(
  next !== null && next !== leaving.id && (await rowsWith(next))['auth.users']?.length === 1,
  'and the app carries on as someone new',
  next,
);

// 6. An answer that got lost: it's done, the phone can't know, and trying again says so.

const unheard = await install();
unheard.loseNextAnswer();
const lost = await unheard.api.deleteShopper(unheard.id).then(
  () => null,
  (e: { kind?: string }) => e,
);
check(lost?.kind === 'offline', 'an answer that got lost isn’t “deleted”', lost);
check(
  (await unheard.api.deleteShopper(unheard.id)) === 'deleted',
  'and trying again says that it is',
  null,
);
// An hour later the old token has run out, and its user can't renew it.
const later = await install();
await handleDeleteMyData(
  new Request(`${url}/functions/v1/delete-my-data`, {
    method: 'POST',
    headers: { apikey: publicKey, Authorization: `Bearer ${later.saved()!.accessToken}` },
  }),
  real,
);
later.saved()!.expiresAt = 0;
check(
  (await later.api.deleteShopper(later.id)) === 'unknown' &&
    (await later.api.shopperId()) !== later.id,
  'an ID that can’t sign in any more is “unknown”, and the new one isn’t deleted instead',
  await later.api.shopperId(),
);

// 7. Twice at once, and a suggestion whose photo arrives just after the last look.

const twice = await install();
await suggest(twice);
const token = { Authorization: `Bearer ${twice.saved()!.accessToken}` };
const both = await Promise.all([ask(token), ask(token)]);
check(
  both.every((r) => r.status === 200) && isDeepStrictEqual(await rowsWith(twice.id), {}),
  'two at once both finish, and nothing is left',
  { statuses: both.map((r) => r.status), left: await rowsWith(twice.id) },
);

const racing = await install();
const sending = submitDeps(env);
const raced = await suggest(racing, {
  uploadPhoto: async (path, bytes, mediaType) => {
    await racing.api.deleteShopper(racing.id);
    await sending.uploadPhoto(path, bytes, mediaType);
  },
});
check(
  raced.status === 500 && isDeepStrictEqual(await rowsWith(racing.id), {}),
  'a suggestion on its way when they delete isn’t stored, and its photo doesn’t stay',
  { raced, left: await rowsWith(racing.id) },
);

// Gone again, so the checks after this one find only their own.
await staying.api.deleteShopper(staying.id);
await db.query('delete from public.products where id = $1', [product]);
await db.query('delete from auth.users where id = $1', [owner.user.id]);
await db.end();

if (failures > 0) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log('\nAll “Delete my data” checks passed.');
