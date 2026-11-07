// Checks the label-reading function's own code against the real API of a local Supabase, with
// Claude's answers stood in: a shopper's photo goes through the AI quota, the photo is stored in
// the private bucket, the list becomes the product's newest one (and the barcode lookup returns
// it), each read is logged, and a refused quota comes back as it is. It runs the function's
// handler in Node rather than the deployed function, so it needs no Claude API key and spends
// nothing. CI runs it after `npx supabase start`.
//
// Usage:
//   npx supabase status -o env > supabase.env
//   npx tsx --env-file=supabase.env scripts/check-label-reading.ts
//
// It changes the read_label limit with the local service role key, so never point it at the
// hosted project.
import { readFileSync } from 'node:fs';
import process from 'node:process';
import {
  HAIKU,
  SONNET,
  type ReadAttempt,
} from '../supabase/functions/_shared/claude-label-reader.ts';
import type { LabelRead } from '../supabase/functions/_shared/label-reading.ts';
import { handleReadLabel, type Deps } from '../supabase/functions/read-label/handler.ts';
import { PHOTO_BUCKET, supabaseDeps } from '../supabase/functions/read-label/supabase-rest.ts';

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
const photo = readFileSync(`data/label-test/${label.photo}`);
const ocrText = `ORGANIC DRIED STRAWBERRIES NET WT 4 OZ ${label.text} Distributed by Example Foods Inc.`;
// A UPC-A no product in the CI database has.
const BARCODE = '036000291452';
const STORED_BARCODE = '00036000291452';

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

function send(token: string | undefined, fields: Record<string, string> = {}) {
  const form = new FormData();
  form.set('photo', new Blob([photo], { type: 'image/jpeg' }), label.photo);
  form.set('ocr_text', ocrText);
  form.set('barcode', BARCODE);
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return handleReadLabel(
    new Request(`${api}/functions/v1/read-label`, {
      method: 'POST',
      headers: { apikey: publicKey!, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: form,
    }),
    deps,
  );
}

const signIn = await fetch(`${api}/auth/v1/signup`, {
  method: 'POST',
  headers: { apikey: publicKey, 'Content-Type': 'application/json' },
  body: '{}',
});
const token = ((await signIn.json()) as { access_token?: string }).access_token;
check(signIn.status === 200 && typeof token === 'string', 'sign in anonymously', signIn.status);
if (!token) process.exit(1);

// 1. Haiku says part is unreadable; Sonnet reads it all. Sonnet's list is stored.
answers = {
  [HAIKU]: answer(HAIKU, read({ unreadable: ['A thumb covers the second line.'] })),
  [SONNET]: answer(SONNET, read()),
};
const first = await send(token);
const out = (await first.json()) as {
  outcome?: string;
  model?: string;
  fallback?: { doubts: string[] };
  snapshot?: { snapshot_id: string; new_product: boolean };
};
check(
  first.status === 200 && out.outcome === 'stored' && out.model === SONNET,
  'a photo Haiku was unsure of is read again by Sonnet and stored',
  out,
);
check(
  out.fallback?.doubts?.[0] === 'unreadable',
  'with the reason it went to Sonnet',
  out.fallback,
);
check(
  out.snapshot?.new_product === true,
  'creating the product, which we didn’t have',
  out.snapshot,
);

const lookup = await fetch(`${api}/rest/v1/rpc/lookup_product`, {
  method: 'POST',
  headers: {
    apikey: publicKey,
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ barcode: STORED_BARCODE }),
});
const found = (await lookup.json()) as {
  ingredients?: { source: string; text: string };
  check_label?: boolean;
};
check(
  found.ingredients?.source === 'label_photo' && found.ingredients.text === label.text,
  'the barcode lookup now returns the label photo’s list',
  found,
);
check(found.check_label === false, 'without suggesting to check the label', found.check_label);

const snapshot = await service(
  `/rest/v1/ingredient_snapshots?id=eq.${out.snapshot?.snapshot_id}&select=photo_path,parsed,fingerprint`,
);
const row = (snapshot.body as { photo_path: string; parsed: { ingredients: unknown[] } }[])[0];
check(
  row?.photo_path?.startsWith(`${STORED_BARCODE}/`) === true && row.parsed.ingredients.length === 3,
  'the list is stored with its photo’s path and the parsed ingredients',
  snapshot,
);

const stored = await fetch(`${api}/storage/v1/object/${PHOTO_BUCKET}/${row?.photo_path}`, {
  headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
});
const bytes = new Uint8Array(await stored.arrayBuffer());
check(
  stored.status === 200 && bytes.length === photo.length,
  'the photo is in the private bucket',
  { status: stored.status, bytes: bytes.length },
);
const asShopper = await fetch(`${api}/storage/v1/object/${PHOTO_BUCKET}/${row?.photo_path}`, {
  headers: { apikey: publicKey, Authorization: `Bearer ${token}` },
});
check(asShopper.status >= 400, 'and a shopper can’t download it', asShopper.status);

// 2. Both models unsure: nothing is stored.
answers = {
  [HAIKU]: answer(HAIKU, read({ unreadable: ['Glare'] })),
  [SONNET]: answer(SONNET, read({ unreadable: ['Glare'] })),
};
const unclear = (await (await send(token)).json()) as { outcome?: string };
check(unclear.outcome === 'unclear', 'when both are unsure, it asks for a clearer photo', unclear);
const lists = await service(
  `/rest/v1/ingredient_snapshots?select=id&photo_path=like.${STORED_BARCODE}/*`,
);
check(
  (lists.body as unknown[]).length === 1,
  'and nothing more is stored for the product',
  lists.body,
);

const log = await service(
  `/rest/v1/label_reads?barcode=eq.${STORED_BARCODE}&select=outcome,attempts,cost_usd,user_id&order=created_at`,
);
const logged = log.body as { outcome: string; attempts: { model: string }[]; user_id: string }[];
check(
  logged.length === 2 &&
    logged[0]!.outcome === 'stored' &&
    logged[1]!.outcome === 'unclear' &&
    logged[0]!.attempts.length === 2,
  'both reads are logged, with each call to Claude',
  logged,
);

// 3. Over the limit: the refusal comes back as it is, and Claude isn't asked.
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
const refused = await send(token);
const refusal = (await refused.json()) as { message?: string };
check(refused.status === 429, 'the third read in an hour returns HTTP 429', refused.status);
check(
  /^You've reached the limit of 2 label reads an hour\. Try again in (1 hour|\d+ minutes)\.$/.test(
    String(refusal.message),
  ),
  'with the message the app shows',
  refusal,
);
check(!asked, 'and Claude isn’t asked', asked);

// 4. Without a session.
const anonymous = await send(undefined);
check(anonymous.status === 401, 'without a session, the read is refused', anonymous.status);

if (failures > 0) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log('\nAll checks passed.');
