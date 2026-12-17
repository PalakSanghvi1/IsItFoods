// Checks the label-reading function's own code against the real API of a local Supabase, with
// Claude's answers stood in: a shopper's photo goes through the AI quota, the photo is stored in
// the private bucket, a trusted read is kept privately until it's confirmed, a confirmed list that
// differs from the product's waits for the owner, also when a second shopper confirms the same list
// from another photo, and becomes the product's newest one (and the barcode lookup returns it) once
// the owner publishes it, as the admin page does. Each read is logged, and a refused quota comes
// back as it is. Each read reserves from the daily AI budget and settles at what it cost, a shopper's
// repeat photo isn't kept again, and the photo of a read whose log fails is deleted. It runs the function's handler in Node rather than the deployed function, so it needs
// no Claude API key and spends nothing. CI runs it after `npx supabase start`.
//
// Usage:
//   npx supabase status -o env > supabase.env
//   npx tsx --env-file=supabase.env scripts/check-label-reading.ts
//
// It adds a product and changes the read_label limit with the local service role key, so never
// point it at the hosted project.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { labelFingerprint } from '../packages/engine/src/rules/fingerprint.ts';
import {
  HAIKU,
  SONNET,
  type ReadAttempt,
} from '../supabase/functions/_shared/claude-label-reader.ts';
import type { LabelRead } from '../supabase/functions/_shared/label-reading.ts';
import { handleReadLabel, NotLogged, type Deps } from '../supabase/functions/read-label/handler.ts';
import { PHOTO_BUCKET, supabaseDeps } from '../supabase/functions/read-label/supabase-rest.ts';
import { databaseClient } from './database.ts';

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

const labels = (
  JSON.parse(readFileSync('data/label-test/labels.json', 'utf8')) as {
    labels: { id: string; photo: string; text: string }[];
  }
).labels;
const label = labels.find((l) => l.id === '05-dried-strawberries')!;
// Another product's list, standing in for USDA data that differs from the label.
const usdaText = labels.find((l) => l.id === '24-mandarin-oranges')!.text;
const photo = readFileSync(`data/label-test/${label.photo}`);
// A second shopper's photo of the same package: the same list, different bytes.
const secondPhoto = Buffer.concat([photo, Buffer.from([0])]);
const ocrText = `ORGANIC DRIED STRAWBERRIES NET WT 4 OZ ${label.text} Distributed by Example Foods Inc.`;
// A UPC-A no product in the CI database has.
const BARCODE = '036000291452';
const STORED_BARCODE = '00036000291452';
const FINGERPRINT = labelFingerprint(label.text);

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

const read = (overrides: Partial<LabelRead> = {}): LabelRead => ({
  found: true,
  text: label.text,
  contains: [],
  mayContain: ['almonds', 'coconut', 'hazelnuts', 'pistachios', 'walnuts'],
  certifications: ['USDA Organic'],
  unreadable: [],
  ...overrides,
});
const answer = (model: string, labelRead: LabelRead): ReadAttempt => ({
  model,
  effort: 'medium',
  read: labelRead,
  stopReason: 'end_turn',
  servedBy: model,
  usage: { input: 5100, output: 1500, thinking: 1100, cacheWrite: 0, cacheRead: 0 },
  costUsd: model === HAIKU ? 0.0013 : 0.0137,
  seconds: 1,
});

/** Claude's answers for the next request, by model. */
let answers: Record<string, ReadAttempt> = {};
const deps: Deps = {
  ready: true,
  ...supabaseDeps({ url: api, serviceKey, anonKey: publicKey }),
  read: async (model) => answers[model] ?? answer(model, read({ unreadable: ['not expected'] })),
  now: () => new Date(),
  newId: () => crypto.randomUUID(),
};

async function service(path: string, init: RequestInit = {}) {
  const res = await fetch(`${api}${path}`, {
    ...init,
    headers: {
      apikey: serviceKey!,
      ...(serviceKey!.split('.').length === 3 ? { Authorization: `Bearer ${serviceKey}` } : {}),
      'Content-Type': 'application/json',
      ...init.headers,
    },
  });
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as unknown) : null };
}

function call(token: string | undefined, form: FormData) {
  return handleReadLabel(
    new Request(`${api}/functions/v1/read-label`, {
      method: 'POST',
      headers: { apikey: publicKey!, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: form,
    }),
    deps,
  );
}

interface ReadAnswer {
  outcome?: string;
  model?: string;
  fingerprint?: string | null;
  fallback?: { doubts: string[] } | null;
  read_id?: string | null;
  can_save?: boolean;
  save_error?: string;
}

/** Sends a label photo to read, as the function's app does. */
function send(token: string | undefined, bytes: Uint8Array = photo) {
  const form = new FormData();
  form.set(
    'photo',
    new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }),
    label.photo,
  );
  form.set('ocr_text', ocrText);
  form.set('barcode', BARCODE);
  return call(token, form);
}

/** Confirms a read: "This matches the package". */
async function confirm(token: string | undefined, readId: string) {
  const form = new FormData();
  form.set('confirm', readId);
  const res = await call(token, form);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function signUp() {
  const res = await fetch(`${api}/auth/v1/signup`, {
    method: 'POST',
    headers: { apikey: publicKey!, 'Content-Type': 'application/json' },
    body: '{}',
  });
  const session = (await res.json()) as { access_token?: string; user?: { id?: string } };
  const token = session.access_token;
  const id = session.user?.id;
  check(
    res.status === 200 && typeof token === 'string' && typeof id === 'string',
    'sign in anonymously',
    res.status,
  );
  if (!token || !id) process.exit(1);
  return { token, id };
}

const db = databaseClient();
await db.connect();

/** The owner, with a made-up account of their own that nobody keeps the password of. */
async function signUpOwner() {
  const res = await fetch(`${api}/auth/v1/signup`, {
    method: 'POST',
    headers: { apikey: publicKey!, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: `${crypto.randomUUID()}@example.com`,
      password: crypto.randomUUID(),
    }),
  });
  const session = (await res.json()) as { access_token?: string; user?: { id?: string } };
  if (!session.access_token || !session.user?.id) {
    throw new Error(`Signing the owner up failed: ${JSON.stringify(session)}`);
  }
  await db.query('insert into public.admins (user_id) values ($1)', [session.user.id]);
  return { token: session.access_token, id: session.user.id };
}

/** "Publish this list" on the admin page, beside the list it was shown next to. */
async function publishLabel(token: string, readId: string, beside: string) {
  const res = await fetch(`${api}/rest/v1/rpc/admin_publish_label`, {
    method: 'POST',
    headers: {
      apikey: publicKey!,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ read_id: readId, beside_fingerprint: beside }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function lookup(token: string) {
  const res = await fetch(`${api}/rest/v1/rpc/lookup_product`, {
    method: 'POST',
    headers: {
      apikey: publicKey!,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ barcode: STORED_BARCODE }),
  });
  return (await res.json()) as {
    ingredients?: { source: string; text: string } | null;
    check_label?: boolean;
  };
}

/** The label photos stored for the product. */
async function storedPhotos(): Promise<string[]> {
  const res = await service(`/storage/v1/object/list/${PHOTO_BUCKET}`, {
    method: 'POST',
    body: JSON.stringify({ prefix: STORED_BARCODE, limit: 100 }),
  });
  return ((res.body as { name: string }[] | null) ?? []).map((o) => o.name);
}

interface LogRow {
  outcome: string;
  user_id: string;
  attempts: { model: string }[];
  raw_text: string | null;
  fingerprint: string | null;
  photo_path: string | null;
  photo_sha256: string | null;
  confirmed_at: string | null;
  published_at: string | null;
}
async function logRow(id: string | null | undefined): Promise<LogRow | undefined> {
  const res = await service(
    `/rest/v1/label_reads?id=eq.${id}&select=outcome,user_id,attempts,raw_text,fingerprint,photo_path,photo_sha256,confirmed_at,published_at`,
  );
  return (res.body as LogRow[] | null)?.[0];
}

async function photoLists(productId: string | undefined) {
  const res = await service(
    `/rest/v1/ingredient_snapshots?select=id&product_id=eq.${productId}&source=eq.label_photo`,
  );
  return (res.body as unknown[] | null) ?? [];
}

const shopper = await signUp();

// 0. The product, with a USDA list that differs from the label's, so one shopper's photo alone
// can't replace it.
const added = await service('/rest/v1/products?select=id', {
  method: 'POST',
  headers: { Prefer: 'return=representation' },
  body: JSON.stringify({ barcode: STORED_BARCODE }),
});
const productId = (added.body as { id: string }[] | null)?.[0]?.id;
check(added.status === 201 && typeof productId === 'string', 'add a product', added);
const monthAgo = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
const usda = await service('/rest/v1/ingredient_snapshots', {
  method: 'POST',
  body: JSON.stringify({
    product_id: productId,
    source: 'usda',
    source_date: monthAgo,
    raw_text: usdaText,
    fingerprint: labelFingerprint(usdaText),
  }),
});
check(usda.status === 201, 'with a USDA list that differs from its label', usda);

// 1. Haiku says part is unreadable; Sonnet reads it all. Sonnet's read is kept, privately.
answers = {
  [HAIKU]: answer(HAIKU, read({ unreadable: ['A thumb covers the second line.'] })),
  [SONNET]: answer(SONNET, read()),
};
const first = await send(shopper.token);
const out = (await first.json()) as ReadAnswer;
check(
  first.status === 200 && out.outcome === 'read' && out.model === SONNET,
  'a photo Haiku was unsure of is read again by Sonnet',
  out,
);
check(
  out.fallback?.doubts?.[0] === 'unreadable',
  'with the reason it went to Sonnet',
  out.fallback,
);
check(
  out.can_save === true &&
    typeof out.read_id === 'string' &&
    out.fingerprint === FINGERPRINT &&
    !('snapshot' in out) &&
    !('save_error' in out),
  'the trusted read comes back with a read_id to confirm',
  out,
);

const unconfirmed = await lookup(shopper.token);
check(
  unconfirmed.ingredients?.source === 'usda' && unconfirmed.check_label === true,
  'a read alone changes nothing: the barcode lookup still returns the USDA list',
  unconfirmed,
);
const noPhotoLists = await photoLists(productId);
check(noPhotoLists.length === 0, 'and no label photo list is stored', noPhotoLists);

const firstRow = await logRow(out.read_id);
check(
  firstRow?.outcome === 'read' &&
    firstRow.user_id === shopper.id &&
    firstRow.raw_text === label.text &&
    firstRow.fingerprint === FINGERPRINT &&
    firstRow.photo_path?.startsWith(`${STORED_BARCODE}/`) === true &&
    firstRow.photo_sha256 === sha256(photo) &&
    firstRow.attempts.length === 2 &&
    firstRow.confirmed_at === null &&
    firstRow.published_at === null,
  'the read is logged with its text, fingerprint, photo, the photo’s SHA-256 and each call to Claude',
  firstRow,
);

const stored = await fetch(`${api}/storage/v1/object/${PHOTO_BUCKET}/${firstRow?.photo_path}`, {
  headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
});
const bytes = new Uint8Array(await stored.arrayBuffer());
check(
  stored.status === 200 && bytes.length === photo.length,
  'the photo is in the private bucket',
  { status: stored.status, bytes: bytes.length },
);
const asShopper = await fetch(`${api}/storage/v1/object/${PHOTO_BUCKET}/${firstRow?.photo_path}`, {
  headers: { apikey: publicKey, Authorization: `Bearer ${shopper.token}` },
});
check(asShopper.status >= 400, 'and a shopper can’t download it', asShopper.status);

// 2. The shopper confirms it. The product's list differs, so it waits for the owner.
const usage = await service(
  '/rest/v1/ai_spend?action=eq.read_label&select=reserved_usd,spent_usd&order=reserved_at',
);
check(
  JSON.stringify(usage.body) === JSON.stringify([{ reserved_usd: 0.2, spent_usd: 0.015 }]),
  'the read reserved 20 cents of the daily budget, and settled at what Haiku and Sonnet cost',
  usage.body,
);

const pending = await confirm(shopper.token, out.read_id!);
check(
  pending.status === 200 && pending.body.status === 'pending' && pending.body.repeat === false,
  'confirming it keeps it pending, since the product’s list differs',
  pending,
);
const pendingRow = await logRow(out.read_id);
check(
  typeof pendingRow?.confirmed_at === 'string' && pendingRow.published_at === null,
  'the read is marked confirmed, not published',
  pendingRow,
);
const stillUsda = await lookup(shopper.token);
check(
  stillUsda.ingredients?.source === 'usda' && (await photoLists(productId)).length === 0,
  'and shoppers still see the USDA list',
  stillUsda,
);

// 3. Both models unsure: the read can't be saved.
answers = {
  [HAIKU]: answer(HAIKU, read({ unreadable: ['Glare'] })),
  [SONNET]: answer(SONNET, read({ unreadable: ['Glare'] })),
};
const unclear = (await (await send(shopper.token)).json()) as ReadAnswer;
check(
  unclear.outcome === 'unclear' && unclear.read_id === null && unclear.can_save === false,
  'when both are unsure, it asks for a clearer photo, and the read can’t be saved',
  unclear,
);

// 4. A second shopper reads the same list from another photo and confirms it. It still waits: the
// second shopper could be the first one's other install.
const other = await signUp();
answers = { [HAIKU]: answer(HAIKU, read()) };
const secondRes = await send(other.token, secondPhoto);
const second = (await secondRes.json()) as ReadAnswer;
check(
  secondRes.status === 200 &&
    second.outcome === 'read' &&
    second.can_save === true &&
    typeof second.read_id === 'string',
  'a second shopper reads the same list from another photo',
  second,
);
const secondRow = await logRow(second.read_id);
check(
  secondRow?.fingerprint === FINGERPRINT &&
    secondRow.photo_sha256 === sha256(secondPhoto) &&
    secondRow.photo_sha256 !== firstRow?.photo_sha256,
  'logged with the same fingerprint and a different photo',
  secondRow,
);

const alsoPending = await confirm(other.token, second.read_id!);
check(
  alsoPending.status === 200 &&
    alsoPending.body.status === 'pending' &&
    alsoPending.body.repeat === false,
  'confirming it keeps it pending too: two shoppers can’t change the list by themselves',
  alsoPending,
);
check(
  (await lookup(shopper.token)).ingredients?.source === 'usda' &&
    (await photoLists(productId)).length === 0,
  'and shoppers still see the USDA list',
  null,
);

// The owner publishes the first one, as the admin page does.
const owner = await signUpOwner();
const published = await publishLabel(owner.token, out.read_id!, labelFingerprint(usdaText));
check(
  published.status === 200 &&
    published.body.status === 'published' &&
    published.body.current === true &&
    published.body.product_id === productId &&
    typeof published.body.snapshot_id === 'string' &&
    typeof published.body.rules_to_recheck === 'number',
  'the owner publishes it',
  published,
);
const notTheOwner = await publishLabel(other.token, second.read_id!, FINGERPRINT);
check(notTheOwner.status === 403, 'which a shopper can’t', notTheOwner);

const found = await lookup(shopper.token);
check(
  found.ingredients?.source === 'label_photo' && found.ingredients.text === label.text,
  'the barcode lookup now returns the label photo’s list',
  found,
);
check(found.check_label === false, 'without suggesting to check the label', found.check_label);

const snapshot = await service(
  `/rest/v1/ingredient_snapshots?id=eq.${String(published.body.snapshot_id)}&select=source,photo_path,fingerprint`,
);
const row = (snapshot.body as { source: string; photo_path: string; fingerprint: string }[])[0];
check(
  row?.source === 'label_photo' &&
    row.fingerprint === FINGERPRINT &&
    row.photo_path === firstRow?.photo_path,
  'the list is stored with its fingerprint and the path of the photo the owner looked at',
  snapshot,
);
const publishedRow = await logRow(second.read_id);
check(
  typeof publishedRow?.confirmed_at === 'string' && typeof publishedRow.published_at === 'string',
  'the second shopper’s photo of the same list is settled with it',
  publishedRow,
);

// 5. Confirming the first read again changes nothing.
const again = await confirm(shopper.token, out.read_id!);
check(
  again.status === 200 && again.body.repeat === true,
  'confirming the first read again says it’s a repeat',
  again,
);
const onePhotoList = await photoLists(productId);
check(onePhotoList.length === 1, 'and publishes nothing more', onePhotoList);

// 6. A shopper can't confirm someone else's read.
const foreign = await confirm(other.token, out.read_id!);
check(
  foreign.status === 404 && foreign.body.error === 'not_found',
  'confirming someone else’s read returns HTTP 404',
  foreign,
);

// 7. The first shopper sends their photo again: it isn't kept again, and they're pointed to their
// read, which is the product's list now.
const photosBefore = await storedPhotos();
answers = { [HAIKU]: answer(HAIKU, read()) };
const repeatRes = await send(shopper.token);
const repeat = (await repeatRes.json()) as ReadAnswer & { repeat?: boolean };
check(
  repeatRes.status === 200 &&
    repeat.read_id === out.read_id &&
    repeat.can_save === true &&
    repeat.repeat === true,
  'a repeat photo from the same shopper answers with their earlier read',
  repeat,
);
const photosAfter = await storedPhotos();
check(photosAfter.length === photosBefore.length, 'and isn’t stored again', photosAfter);

// 8. A third shopper's read whose log fails: its photo doesn't stay behind.
const third = await signUp();
const logRead = deps.logRead;
deps.logRead = async () => Promise.reject(new NotLogged('the database refused it'));
const quiet = console.error;
console.error = () => {};
const unlogged = (await (
  await send(third.token, Buffer.concat([photo, Buffer.from([1])]))
).json()) as ReadAnswer;
console.error = quiet;
deps.logRead = logRead;
check(unlogged.can_save === false, 'a read whose log fails can’t be saved', unlogged);
const photosLeft = await storedPhotos();
check(photosLeft.length === photosBefore.length, 'and its photo is deleted', photosLeft);

const log = await service(
  `/rest/v1/label_reads?barcode=eq.${STORED_BARCODE}&select=outcome,user_id,repeat_of,photo_path&order=created_at`,
);
const logged = log.body as {
  outcome: string;
  user_id: string;
  repeat_of: string | null;
  photo_path: string | null;
}[];
check(
  logged.map((r) => `${r.outcome}:${r.user_id}`).join() ===
    [
      `read:${shopper.id}`,
      `unclear:${shopper.id}`,
      `read:${other.id}`,
      `read:${shopper.id}`,
    ].join(),
  'every logged read is there',
  logged,
);
check(
  logged[3]?.repeat_of === out.read_id && logged[3]?.photo_path === null,
  'the repeat is logged pointing to the earlier read, without a photo',
  logged[3],
);

// 9. Over the limit: the refusal comes back as it is, and Claude isn't asked.
const limit = await service('/rest/v1/ai_limits?action=eq.read_label', {
  method: 'PATCH',
  body: JSON.stringify({ per_hour: 2, per_day: 2 }),
});
check(limit.status === 204 || limit.status === 200, 'set the label-read limit to 2', limit);
let asked = false;
answers = {};
const before = deps.read;
deps.read = async (model) => {
  asked = true;
  return before(model, { data: '', mediaType: 'image/jpeg' });
};
const refused = await send(shopper.token);
const refusal = (await refused.json()) as { message?: string };
check(refused.status === 429, 'a read over the hourly limit returns HTTP 429', refused.status);
check(
  /^You've reached the limit of 2 label reads an hour\. Try again in (1 hour|\d+ minutes)\.$/.test(
    String(refusal.message),
  ),
  'with the message the app shows',
  refusal,
);
check(!asked, 'and Claude isn’t asked', asked);
const overLimit = await confirm(shopper.token, out.read_id!);
check(
  overLimit.status === 200 && overLimit.body.repeat === true,
  'confirming doesn’t use the quota: it still works over the limit',
  overLimit,
);

// 10. Without a session.
const anonymous = await send(undefined);
check(anonymous.status === 401, 'without a session, the read is refused', anonymous.status);
const anonymousConfirm = await confirm(undefined, out.read_id!);
check(anonymousConfirm.status === 401, 'and so is confirming one', anonymousConfirm);

// The other checks sign up an owner of their own.
await db.query('delete from public.admins where user_id = $1', [owner.id]);
await db.end();

if (failures > 0) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log('\nAll checks passed.');
