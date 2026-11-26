// Checks the correction function's own code against the real API of a local Supabase: a shopper's
// suggestion is stored with the list they were shown, a claim that could make a verdict less
// strict is refused without evidence, a photo lands in the private bucket with its evidence row,
// the same request sent twice is stored once, shoppers read only their own suggestions and can't
// write them or read the photos directly, a suggestion about a list that has changed since is
// refused, a photo an earlier try left is removed once the suggestion is stored, two tries of a
// suggestion at the same moment store it once with its photo on one use of the quota, and the limit
// refuses with a clear message. Then the AI pre-check (step 5.3), with a stand-in for Claude: it reads the evidence
// photo, judges with the published ingredient database and the active rules, and stores its result
// where shoppers can't read it. It runs the function's handler in Node rather than the deployed
// function. CI runs it after the ingredient database is published to the local Supabase
// (check-knowledge-base.ts).
//
// Usage:
//   npx supabase status -o env > supabase.env
//   npx tsx --env-file=supabase.env scripts/check-corrections.ts
//
// It adds a product and changes the check_submission limit with the local service role key, so
// never point it at the hosted project.
import process from 'node:process';
import { isDeepStrictEqual } from 'node:util';
import { labelFingerprint } from '../packages/engine/src/rules/fingerprint.ts';
import type { EvidenceReading } from '../packages/engine/src/review/review.ts';
import { HAIKU } from '../supabase/functions/_shared/claude-label-reader.ts';
import type { EvidenceRequest } from '../supabase/functions/_shared/evidence-reading.ts';
import { preCheckRest } from '../supabase/functions/_shared/pre-check-rest.ts';
import { runPreCheck, type PreCheck } from '../supabase/functions/_shared/pre-check.ts';
import { reserveAiBudget, settleAiSpend } from '../supabase/functions/_shared/supabase-rest.ts';
import { handleSubmitCorrection } from '../supabase/functions/submit-correction/handler.ts';
import { supabaseDeps } from '../supabase/functions/submit-correction/supabase-rest.ts';
import { TINY_JPEG as JPEG } from '../supabase/functions/submit-correction/test-images.ts';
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

// A UPC-A no product in the CI database has, with a list that has lecithin and whey.
const BARCODE = '041303006016';
const STORED_BARCODE = '00041303006016';
const LIST = 'Enriched wheat flour, sugar, palm oil, whey, soy lecithin, salt.';
const SHOWN = labelFingerprint(LIST);

const env = { url: api, serviceKey, anonKey: publicKey };

// The pre-checks started, and what the stand-in for Claude was asked. It reads every piece of
// evidence as the maker's statement that the whey is from microbial-rennet cheese.
const preChecks: Promise<string>[] = [];
const asked: { request: EvidenceRequest; photo: string | null }[] = [];
const deps = {
  ...supabaseDeps(env),
  startPreCheck: (submissionId: string) => {
    preChecks.push(
      runPreCheck(submissionId, {
        ready: true,
        ...preCheckRest(env),
        // As the function does: each run reserves from the daily AI budget, and settles.
        budget: {
          reserve: async () => {
            const reserved = await reserveAiBudget(env, 'check_submission');
            return reserved.ok ? reserved.spendId : null;
          },
          settle: (spendId, cost) => settleAiSpend(env, spendId, cost),
        },
        read: async (model, request, photo) => {
          asked.push({ request, photo: photo?.data ?? null });
          const answer: EvidenceReading = {
            summary: 'The maker says the whey is from cheese made with microbial rennet.',
            source: { kind: 'maker_statement', from: 'the maker', date: '2026-10-20' },
            products: { covers: 'this_product', named: 'Test sandwich cookies' },
            facts: request.places
              .filter((p) => p.ingredient === 'whey')
              .map((p) => ({
                place: p.number,
                sources: ['fermentation_additive'],
                says: 'only',
                otherSource: '',
                foundIn: photo ? 'photo' : 'note',
                quote: 'microbial rennet',
              })),
            instructions: '',
            answer: 'supported',
            unreadable: [],
          };
          return {
            model,
            effort: 'medium',
            answer,
            linkRead: false,
            pageText: null,
            servedBy: null,
            usage: { input: 0, output: 0, thinking: 0, cacheWrite: 0, cacheRead: 0 },
            costUsd: 0,
            seconds: 0,
          };
        },
        now: () => new Date(),
      }),
    );
  },
};
const serviceAuth: Record<string, string> = {
  apikey: serviceKey,
  ...(serviceKey.split('.').length === 3 ? { Authorization: `Bearer ${serviceKey}` } : {}),
};

/** The photos in the bucket under a request, whichever try put them there. */
async function photosOf(shopper: string, requestId: string) {
  const list = async (prefix: string, search: string) => {
    const res = await fetch(`${api}/storage/v1/object/list/evidence-photos`, {
      method: 'POST',
      headers: { ...serviceAuth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefix, search, limit: 100 }),
    });
    if (!res.ok) throw new Error(`Listing photos: HTTP ${res.status} ${await res.text()}`);
    // A folder is listed too, without an id.
    return ((await res.json()) as { name: string; id: string | null }[])
      .filter((o) => o.id !== null)
      .map((o) => `${prefix}/${o.name}`);
  };
  return [
    ...(await list(shopper, requestId)),
    ...(await list(`${shopper}/${requestId}`, '')),
  ].sort();
}

async function photoBytes(path: string) {
  const res = await fetch(`${api}/storage/v1/object/evidence-photos/${path}`, {
    headers: serviceAuth,
  });
  return { ok: res.ok, status: res.status, bytes: new Uint8Array(await res.arrayBuffer()) };
}
const same = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((v, i) => v === b[i]);

async function service(path: string, init: RequestInit = {}) {
  const res = await fetch(`${api}${path}`, {
    ...init,
    headers: { ...serviceAuth, 'Content-Type': 'application/json', ...init.headers },
  });
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as unknown) : null };
}

async function asShopper(token: string, path: string, init: RequestInit = {}) {
  const res = await fetch(`${api}${path}`, {
    ...init,
    headers: {
      apikey: publicKey!,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...init.headers,
    },
  });
  return { status: res.status, text: await res.text() };
}

async function signUp() {
  const res = await fetch(`${api}/auth/v1/signup`, {
    method: 'POST',
    headers: { apikey: publicKey!, 'Content-Type': 'application/json' },
    body: '{}',
  });
  const session = (await res.json()) as { access_token?: string; user?: { id?: string } };
  if (!session.access_token || !session.user?.id) throw new Error('Anonymous sign-in failed');
  return { token: session.access_token, id: session.user.id };
}

async function send(
  token: string,
  fields: Record<string, string | Blob>,
  using: typeof deps = deps,
) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  const res = await handleSubmitCorrection(
    new Request(`${api}/functions/v1/submit-correction`, {
      method: 'POST',
      headers: { apikey: publicKey!, Authorization: `Bearer ${token}` },
      body: form,
    }),
    using,
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

// The ingredient database must be published first, or the engine has no diets to judge with.
const diets = await service('/rest/v1/diets?select=id');
if (!Array.isArray(diets.body) || diets.body.length === 0) {
  console.error('Publish the ingredient database first (scripts/check-knowledge-base.ts).');
  process.exit(1);
}

// A product with a list.
const product = await service('/rest/v1/products?select=id', {
  method: 'POST',
  headers: { Prefer: 'return=representation' },
  body: JSON.stringify({ barcode: STORED_BARCODE, name: 'Test sandwich cookies' }),
});
const productId = (product.body as { id: string }[])[0]!.id;
await service('/rest/v1/ingredient_snapshots', {
  method: 'POST',
  body: JSON.stringify({
    product_id: productId,
    source: 'usda',
    source_date: '2026-04-01',
    raw_text: LIST,
    fingerprint: SHOWN,
  }),
});

const a = await signUp();
const b = await signUp();

// 1. A claim that can only be stricter needs no evidence.
const egg = {
  barcode: BARCODE,
  label_fingerprint: SHOWN,
  scope: 'product',
  ingredient: 'lecithin',
  comes_from: 'egg',
};
const first = crypto.randomUUID();
const stricter = await send(a.token, { ...egg, request_id: first });
check(
  stricter.status === 200 &&
    stricter.body.direction === 'stricter' &&
    stricter.body.repeat === false,
  'a claim that can only make verdicts stricter is stored without evidence',
  stricter,
);
const row = await service(
  `/rest/v1/submissions?request_id=eq.${first}` +
    '&select=submitted_by,claim,barcode,product_id,label_fingerprint,label_source,status',
);
check(
  isDeepStrictEqual(row.body, [
    {
      submitted_by: a.id,
      claim: 'Eggs',
      barcode: STORED_BARCODE,
      product_id: productId,
      label_fingerprint: SHOWN,
      label_source: 'usda',
      status: 'pending',
    },
  ]),
  'it records the shopper, the claim in the database’s words, and the list they were shown',
  row.body,
);

// 2. Sent again after a lost answer: stored once.
const again = await send(a.token, { ...egg, request_id: first });
const copies = await service(`/rest/v1/submissions?request_id=eq.${first}&select=id`);
check(
  again.status === 200 &&
    again.body.repeat === true &&
    Array.isArray(copies.body) &&
    copies.body.length === 1,
  'the same request sent again is stored once',
  { again, copies: copies.body },
);

// 3. A claim that could make a verdict less strict needs evidence.
const microbial = {
  barcode: BARCODE,
  label_fingerprint: SHOWN,
  scope: 'product',
  ingredient: 'whey',
  comes_from: 'fermentation_additive',
};
const bare = await send(a.token, { ...microbial, request_id: crypto.randomUUID() });
check(
  bare.status === 422 && bare.body.error === 'needs_evidence',
  'a claim that could make a verdict less strict is refused without evidence',
  bare,
);

// 4. With a photo and a note: the photo in the private bucket, the evidence beside the claim.
const withPhoto = crypto.randomUUID();
const safer = await send(a.token, {
  ...microbial,
  request_id: withPhoto,
  note: 'The maker replied that the cheese uses microbial rennet.',
  photo: new Blob([JPEG], { type: 'image/jpeg' }),
});
check(
  safer.status === 200 && (safer.body.direction === 'safer' || safer.body.direction === 'mixed'),
  'a safer claim with a photo is stored',
  safer,
);
const evidence = await service(
  `/rest/v1/submissions?request_id=eq.${withPhoto}&select=evidence(file_path,note,submitted_by)`,
);
const path = (await photosOf(a.id, withPhoto))[0]!;
check(
  new RegExp(`^${a.id}/${withPhoto}/[0-9a-f-]{36}\\.jpg$`).test(path),
  'the photo is under its shopper and request, at its try’s own path',
  path,
);
check(
  isDeepStrictEqual(evidence.body, [
    {
      evidence: {
        file_path: path,
        note: 'The maker replied that the cheese uses microbial rennet.',
        submitted_by: a.id,
      },
    },
  ]),
  'its evidence row points to the photo',
  evidence.body,
);
const stored = await photoBytes(path);
check(stored.ok && same(stored.bytes, JPEG), 'the photo is in the evidence-photos bucket', {
  status: stored.status,
  bytes: stored.bytes.length,
});

// 5. Shoppers read only their own, and write nothing directly.
const own = await asShopper(a.token, '/rest/v1/submissions?select=id');
check(
  own.status === 200 && (JSON.parse(own.text) as unknown[]).length === 2,
  'a shopper reads their own suggestions',
  own,
);
const others = await asShopper(b.token, '/rest/v1/submissions?select=id');
check(others.status === 200 && others.text === '[]', 'another shopper can’t read them', others);
const direct = await asShopper(a.token, '/rest/v1/submissions', {
  method: 'POST',
  body: JSON.stringify({ claim: 'Approve me', barcode: STORED_BARCODE }),
});
check(
  direct.status === 401 || direct.status === 403,
  'a shopper can’t write a suggestion directly',
  direct,
);
const photoAsShopper = await asShopper(a.token, `/storage/v1/object/evidence-photos/${path}`, {
  method: 'GET',
});
check(
  photoAsShopper.status >= 400,
  'a shopper can’t read evidence photos, even their own',
  photoAsShopper.status,
);
const notSignedIn = await handleSubmitCorrection(
  new Request(`${api}/functions/v1/submit-correction`, { method: 'POST', body: new FormData() }),
  deps,
);
check(notSignedIn.status === 401, 'without a session, nothing is sent', notSignedIn.status);

// 6. A list that has changed since the shopper saw it, and photos earlier tries left (as the other
// shopper, so the counts above stay as they are).
const stale = await send(b.token, {
  ...egg,
  label_fingerprint: 'v2:0000000000000000',
  request_id: crypto.randomUUID(),
});
check(
  stale.status === 400 &&
    typeof stale.body.message === 'string' &&
    stale.body.message.startsWith(
      "This product's ingredient list has changed since you opened it.",
    ),
  'a suggestion about a list that has changed since is refused',
  stale,
);
const retried = crypto.randomUUID();
const earlier = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
// One that died before it was stored, and one from the function before each try had its own path.
for (const name of [`${crypto.randomUUID()}.jpg`, null]) {
  const left = `${b.id}/${retried}${name === null ? '.jpg' : `/${name}`}`;
  await deps.uploadPhoto(left, earlier, 'image/jpeg');
  const over = await deps.uploadPhoto(left, JPEG, 'image/jpeg').then(
    () => 'replaced',
    (e: unknown) => String(e),
  );
  check(
    over !== 'replaced' && same((await photoBytes(left)).bytes, earlier),
    'a photo is never put over one already there',
    over,
  );
}
const leftBefore = await photosOf(b.id, retried);
const retry = await send(b.token, {
  ...microbial,
  request_id: retried,
  note: 'The maker replied that the cheese uses microbial rennet.',
  photo: new Blob([JPEG], { type: 'image/jpeg' }),
});
const leftAfter = await photosOf(b.id, retried);
check(
  leftBefore.length === 2 &&
    retry.status === 200 &&
    !('unused_photos' in retry.body) &&
    leftAfter.length === 1 &&
    !leftBefore.includes(leftAfter[0]!) &&
    same((await photoBytes(leftAfter[0]!)).bytes, JPEG),
  'once a suggestion is stored, photos earlier tries of it left are removed',
  { leftBefore, retry, leftAfter },
);
await deps.removePhoto(leftBefore[0]!);
check(true, 'removing a photo that isn’t there does nothing', null);

// 7. Two tries of the same suggestion at the same moment (as a third shopper). Both look for an
// earlier copy before either is stored, and both have put their photo in the bucket before either
// is stored, which lost the photo and used the quota twice before 20261124192000.
const c = await signUp();
/** Everyone who waits goes on once all have arrived, or after a while if one never does. */
function meeting(size: number) {
  let open!: () => void;
  const all = new Promise<void>((r) => (open = r));
  setTimeout(open, 20_000).unref();
  return async () => {
    if (--size === 0) open();
    await all;
  };
}
async function settled(requestId: string) {
  const rows = await service(
    `/rest/v1/submissions?request_id=eq.${requestId}&select=id,evidence(file_path)`,
  );
  const uses = await service(
    `/rest/v1/ai_usage?user_id=eq.${c.id}&request_id=eq.${requestId}&select=tries`,
  );
  const photos = await photosOf(c.id, requestId);
  const photo = photos[0] ? await photoBytes(photos[0]) : null;
  return {
    rows: rows.body as { id: string; evidence: { file_path: string } | null }[],
    uses: uses.body as { tries: number }[],
    photos,
    whole: photo !== null && photo.ok && same(photo.bytes, JPEG),
  };
}
const withBoth = {
  ...microbial,
  note: 'The maker replied that the cheese uses microbial rennet.',
  photo: new Blob([JPEG], { type: 'image/jpeg' }),
};
for (const order of ['either first', 'the one that uploaded first last'] as const) {
  const requestId = crypto.randomUUID();
  const looked = meeting(2);
  const uploaded = meeting(2);
  let uploads = 0;
  let otherIsStored!: () => void;
  const otherStored = new Promise<void>((r) => (otherIsStored = r));
  const tries = await Promise.all(
    [0, 1].map(async () => {
      let uploadedFirst = false;
      const res = await send(
        c.token,
        { ...withBoth, request_id: requestId },
        {
          ...deps,
          findStored: async (...args) => {
            const found = await deps.findStored(...args);
            await looked();
            return found;
          },
          uploadPhoto: async (...args) => {
            await deps.uploadPhoto(...args);
            uploadedFirst = ++uploads === 1;
            await uploaded();
          },
          storeSubmission: async (args) => {
            if (order !== 'either first' && uploadedFirst) await otherStored;
            return deps.storeSubmission(args);
          },
        },
      );
      if (!uploadedFirst) otherIsStored();
      return res;
    }),
  );
  const s = await settled(requestId);
  check(
    tries.every((t) => t.status === 200 && t.body.submission_id === s.rows[0]?.id) &&
      tries.filter((t) => t.body.repeat === false).length === 1 &&
      s.rows.length === 1,
    `two tries at the same moment (${order}) are stored once, and get the same answer`,
    { tries, rows: s.rows },
  );
  check(
    s.photos.length === 1 && s.photos[0] === s.rows[0]?.evidence?.file_path && s.whole,
    'the suggestion has its photo, and there’s no other',
    s,
  );
  check(isDeepStrictEqual(s.uses, [{ tries: 2 }]), 'and the quota was used once for both', s.uses);
}

// A call whose answer is lost after the database stored it, and one refused.
const unheard = crypto.randomUUID();
let heard = false;
const settledLater = await send(
  c.token,
  { ...withBoth, request_id: unheard },
  {
    ...deps,
    storeSubmission: async (args) => {
      const stored = await deps.storeSubmission(args);
      if (heard) return stored;
      heard = true;
      throw new Error('connection reset');
    },
  },
);
const afterUnheard = await settled(unheard);
check(
  settledLater.status === 200 &&
    settledLater.body.submission_id === afterUnheard.rows[0]?.id &&
    afterUnheard.photos.length === 1 &&
    afterUnheard.photos[0] === afterUnheard.rows[0]?.evidence?.file_path &&
    afterUnheard.whole,
  'a suggestion stored by a call whose answer was lost keeps its photo',
  { settledLater, afterUnheard },
);
const refusedId = crypto.randomUUID();
const refused = await send(c.token, {
  ...withBoth,
  label_fingerprint: 'v2:0000000000000000',
  request_id: refusedId,
});
const afterRefused = await settled(refusedId);
check(
  refused.status === 400 && afterRefused.rows.length === 0 && afterRefused.photos.length === 0,
  'a suggestion that’s refused leaves no photo',
  { refused, afterRefused },
);

// 8. The limit: two suggestions an hour for this check.
const original = await service('/rest/v1/ai_limits?action=eq.check_submission&select=per_hour');
const limit = await service('/rest/v1/ai_limits?action=eq.check_submission', {
  method: 'PATCH',
  body: JSON.stringify({ per_hour: 2 }),
});
check(limit.status === 204, 'the check sets the limit to two an hour', limit);
const over = await send(a.token, { ...egg, request_id: crypto.randomUUID() });
check(
  over.status === 429 &&
    typeof over.body.message === 'string' &&
    over.body.message.startsWith("You've reached the limit of 2 suggestions an hour."),
  'over the limit, the shopper hears the limit and when to try again',
  over,
);
await service('/rest/v1/ai_limits?action=eq.check_submission', {
  method: 'PATCH',
  body: JSON.stringify({ per_hour: (original.body as { per_hour: number }[])[0]!.per_hour }),
});

// 9. The pre-checks, which ran in the background.
const ran = await Promise.all(preChecks);
check(
  ran.filter((r) => r === 'checked').length === 6 && !ran.includes('failed'),
  'every stored suggestion is pre-checked once, and a repeat isn’t checked again',
  ran,
);
const checkOf = async (requestId: string) => {
  const { body } = await service(
    `/rest/v1/submissions?request_id=eq.${requestId}` +
      '&select=id,ai_check,ai_checked_at,ai_check_attempts,ai_check_error,status',
  );
  return (
    body as {
      id: string;
      ai_check: PreCheck | null;
      ai_checked_at: string | null;
      ai_check_attempts: number;
      ai_check_error: string | null;
      status: string;
    }[]
  )[0]!;
};
const bareCheck = await checkOf(first);
check(
  bareCheck.ai_check?.review.support === 'no_evidence' &&
    bareCheck.ai_check.checkedWith.model === null &&
    bareCheck.ai_check_attempts === 1 &&
    bareCheck.status === 'pending',
  'a suggestion without evidence is checked against the rules without Claude',
  bareCheck,
);
const photoCheck = await checkOf(withPhoto);
const suggested = photoCheck.ai_check?.review.rules[0];
check(
  photoCheck.ai_check?.version === 3 &&
    photoCheck.ai_check.checkedWith.model === HAIKU &&
    photoCheck.ai_check.checkedWith.list.fingerprint === SHOWN &&
    photoCheck.ai_check.review.support === 'supported' &&
    photoCheck.ai_checked_at !== null &&
    isDeepStrictEqual(suggested?.rule, {
      scope: 'product',
      scopeId: STORED_BARCODE,
      market: 'US',
      ingredient: 'whey',
      within: null,
      comesFrom: ['fermentation_additive'],
      evidenceKind: 'manufacturer_statement',
      evidenceDate: '2026-10-20',
      verifiedLabels: [{ product: STORED_BARCODE, fingerprint: SHOWN }],
    }) &&
    suggested?.direction === safer.body.direction,
  'a suggestion with a photo has the rule its evidence supports, with the engine’s direction',
  photoCheck,
);
check(
  asked.length === 5 &&
    asked.some((a) => a.photo === Buffer.from(JPEG).toString('base64')) &&
    asked.every((a) => a.request.places.some((p) => p.ingredient === 'whey')),
  'Claude is given the photo and the places on the product’s list',
  asked.map((a) => ({ photo: a.photo?.length, places: a.request.places.length })),
);

// An active rule that disagrees is found, and a check that’s done isn’t run again.
const db = databaseClient();
await db.connect();
const { rows: rules } = await db.query<{ id: string }>(
  `insert into public.rules
     (scope, scope_id, ingredient_id, comes_from, evidence_kind, evidence_date, status, verified_at)
   values ('product', $1, 'whey', '{rennet_byproduct}', 'manufacturer_statement', '2026-03-12',
     'active', now())
   returning id`,
  [STORED_BARCODE],
);
const ruleId = rules[0]!.id;
await db.query(
  'insert into public.rule_labels (rule_id, barcode, fingerprint) values ($1, $2, $3)',
  [ruleId, STORED_BARCODE, SHOWN],
);
await service(`/rest/v1/submissions?id=eq.${photoCheck.id}`, {
  method: 'PATCH',
  body: JSON.stringify({ ai_check_claimed_at: '2026-01-01T00:00:00Z' }),
});
preChecks.length = 0;
deps.startPreCheck(photoCheck.id);
check(
  (await preChecks[0]) === 'skipped',
  'a check that’s done isn’t run again',
  await preChecks[0],
);
await service(`/rest/v1/submissions?id=eq.${photoCheck.id}`, {
  method: 'PATCH',
  body: JSON.stringify({ ai_check: null, ai_checked_at: null }),
});
deps.startPreCheck(photoCheck.id);
await Promise.all(preChecks);
const withRule = await checkOf(withPhoto);
check(
  isDeepStrictEqual(withRule.ai_check?.review.rules[0]?.related, [{ kind: 'disagrees', ruleId }]) &&
    withRule.ai_check_attempts === 2,
  'a conflicting active rule is found',
  withRule.ai_check?.review,
);
await db.query('delete from public.rules where id = $1', [ruleId]);
await db.end();

const readCheck = await asShopper(a.token, '/rest/v1/submissions?select=id,ai_check');
check(
  readCheck.status === 401 || readCheck.status === 403,
  'a shopper can’t read the pre-check of their own suggestion',
  readCheck,
);

if (failures > 0) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log('\nAll correction checks passed.');
