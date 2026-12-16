// Checks the admin app's side of the backend (build plan step 5.4) against the real API of a local
// Supabase: the owner signs in with an email and password, and nobody else (no session, a shopper,
// another account) can read or do anything. Then the owner's work: the queue, an evidence photo from
// the private bucket with their own session, checking a suggestion again (with a stand-in for Claude)
// on a quota of their own, approving a rule the engine has checked, the same approval sent twice, two
// approvals for one spot at the same moment, a list or a release that changes meanwhile, undoing,
// label photos, a rule checked again after its label changed, rules written without a suggestion
// (step 5.1) and then used for more of the brand's products, and rules published to phones. It runs the admin-review function's handler in Node rather than the deployed function.
// CI runs it after check-corrections.ts.
//
// Usage:
//   npx supabase status -o env > supabase.env
//   npx tsx --env-file=supabase.env scripts/check-admin.ts
//
// It makes accounts and an admin, so never point it at the hosted project.
import process from 'node:process';
import { isDeepStrictEqual } from 'node:util';
import {
  approvalKey,
  checkApproval,
  labelFingerprint,
  labelPlaces,
  matchLabel,
  parseLabel,
  readRelease,
  RELEASE_FORMAT,
  type ApprovalEvidence,
  type ApprovalRule,
  type EvidenceReading,
  type SourceRule,
} from '../packages/engine/src/index.ts';
import type { BrandProducts, RuleRow } from '../apps/admin/src/api/types.ts';
import { candidates, reusableEvidence } from '../apps/admin/src/model/more.ts';
import { nextRelease } from '../apps/admin/src/model/publication.ts';
import { preCheckRest } from '../supabase/functions/_shared/pre-check-rest.ts';
import { runPreCheck } from '../supabase/functions/_shared/pre-check.ts';
import { settleAiSpend } from '../supabase/functions/_shared/supabase-rest.ts';
import { handleAdminReview, type Deps } from '../supabase/functions/admin-review/handler.ts';
import { supabaseDeps } from '../supabase/functions/admin-review/supabase-rest.ts';
import { handleSubmitCorrection } from '../supabase/functions/submit-correction/handler.ts';
import { supabaseDeps as submitDeps } from '../supabase/functions/submit-correction/supabase-rest.ts';
import { TINY_JPEG } from '../supabase/functions/submit-correction/test-images.ts';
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

const env = { url: api, serviceKey, anonKey: publicKey };
const db = databaseClient();
await db.connect();

// Products no other check uses. Two suggestions are about the first, so about one spot.
const BARCODE = '041303006023';
const STORED = '00041303006023';
const LIST = 'Wheat flour, cheese (milk, cultures, salt, enzymes), whey, natural flavors.';
const SHOWN = labelFingerprint(LIST);
// And two with that list that nobody has suggested anything about.
const UNASKED = '00041303006030';
const LOOKALIKE = '00041303006047';
for (const [barcode, name] of [
  [STORED, 'Test crackers'],
  [UNASKED, 'Unasked test biscuits'],
  [LOOKALIKE, 'Unasked test biscuits, large'],
]) {
  await db.query(
    `with added as (
       insert into public.products (barcode, name, brand_name) values ($1, $2, 'Test brand')
       returning id)
     insert into public.ingredient_snapshots (product_id, source, source_date, raw_text, fingerprint)
     select id, 'usda', '2026-04-01', $3, $4 from added`,
    [barcode, name, LIST, SHOWN],
  );
}

// Who's who

interface Person {
  id: string;
  token: string;
}

async function signUp(body: Record<string, unknown>): Promise<Person> {
  const res = await fetch(`${api}/auth/v1/signup`, {
    method: 'POST',
    headers: { apikey: publicKey!, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const session = (await res.json()) as { access_token?: string; user?: { id?: string } };
  if (!session.access_token || !session.user?.id) {
    throw new Error(`Signing up failed: ${JSON.stringify(session)}`);
  }
  return { id: session.user.id, token: session.access_token };
}

/** A made-up account, with a password nobody keeps. */
const account = () => ({
  email: `${crypto.randomUUID()}@example.com`,
  password: crypto.randomUUID(),
});
const ownerAccount = account();
const { id: ownerId } = await signUp(ownerAccount);
const other = await signUp(account());
const shopper = await signUp({});
await db.query('insert into public.admins (user_id) values ($1)', [ownerId]);

// As the page signs in.
const signedIn = await fetch(`${api}/auth/v1/token?grant_type=password`, {
  method: 'POST',
  headers: { apikey: publicKey, 'Content-Type': 'application/json' },
  body: JSON.stringify(ownerAccount),
});
const ownerSession = (await signedIn.json()) as { access_token?: string };
check(
  signedIn.ok && typeof ownerSession.access_token === 'string',
  'the owner signs in with an email and password',
  signedIn.status,
);
const owner: Person = { id: ownerId, token: ownerSession.access_token ?? '' };

const headers = (token: string | null) => ({
  apikey: publicKey!,
  ...(token !== null && { Authorization: `Bearer ${token}` }),
  'Content-Type': 'application/json',
});

async function rpc(token: string | null, name: string, args: Record<string, unknown> = {}) {
  const res = await fetch(`${api}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: headers(token),
    body: JSON.stringify(args),
  });
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as unknown) : null };
}

async function photo(token: string, bucket: string, path: string) {
  const res = await fetch(`${api}/storage/v1/object/${bucket}/${path}`, {
    headers: headers(token),
  });
  return { ok: res.ok, status: res.status, bytes: new Uint8Array(await res.arrayBuffer()) };
}

// Suggestions, as the app sends them.

async function suggest(fields: Record<string, string>, withPhoto = true): Promise<string> {
  const form = new FormData();
  const all = {
    request_id: crypto.randomUUID(),
    barcode: BARCODE,
    label_fingerprint: SHOWN,
    scope: 'brand',
    ...fields,
  };
  for (const [name, value] of Object.entries(all)) form.set(name, value);
  if (withPhoto) {
    form.set('photo', new Blob([TINY_JPEG as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }));
  }
  const res = await handleSubmitCorrection(
    new Request(`${api}/functions/v1/submit-correction`, {
      method: 'POST',
      headers: { apikey: publicKey!, Authorization: `Bearer ${shopper.token}` },
      body: form,
    }),
    { ...submitDeps(env), startPreCheck: () => {} },
  );
  const body = (await res.json()) as { submission_id?: string };
  if (!body.submission_id) throw new Error(`Sending failed: ${JSON.stringify(body)}`);
  return body.submission_id;
}

const whey = { ingredient: 'whey', comes_from: 'fermentation_additive' };
const first = await suggest(whey);
const second = await suggest(whey);

// The function, with a stand-in for Claude that reads every photo as the mockup's email.

let claudeFails = false;
const deps: Deps = {
  ...supabaseDeps(env),
  checkAgain: (submissionId, reviewer, spendId) =>
    runPreCheck(submissionId, {
      ready: true,
      ...preCheckRest(env, { reviewer }),
      budget: {
        reserve: async () => spendId,
        settle: (spend, cost) => settleAiSpend(env, spend, cost),
      },
      read: async (model, request) => {
        const answer: EvidenceReading = {
          summary: 'The maker says the cheese is made with microbial enzymes.',
          source: { kind: 'maker_statement', from: 'the maker', date: '2026-10-20' },
          products: { covers: 'this_product', named: 'Test crackers' },
          facts: request.places
            .filter((p) => p.ingredient === 'enzymes')
            .map((p) => ({
              place: p.number,
              sources: ['fermentation_additive'],
              says: 'only',
              otherSource: '',
              foundIn: 'photo',
              quote: 'The cheese is made with microbial enzymes',
            })),
          instructions: '',
          answer: 'not_addressed',
          unreadable: [],
        };
        return {
          model,
          effort: 'medium',
          ...(claudeFails ? { error: 'API error 529' } : { answer }),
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
  now: () => new Date(),
};

async function call(token: string | null, body: Record<string, unknown>) {
  const res = await handleAdminReview(
    new Request(`${api}/functions/v1/admin-review`, {
      method: 'POST',
      headers: headers(token),
      body: JSON.stringify(body),
    }),
    deps,
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

// 1. Nobody but the owner

const serviceAuth: Record<string, string> = {
  apikey: serviceKey,
  ...(serviceKey.split('.').length === 3 && { Authorization: `Bearer ${serviceKey}` }),
};

const calls: [string, Record<string, unknown>][] = [
  ['admin_queue', {}],
  ['admin_submission', { submission: first }],
  ['admin_rules', {}],
  ['admin_label_changes', {}],
  ['admin_lists', {}],
  ['admin_brand_products', { brand: 'Test brand' }],
  ['admin_brand_names', { search: 'Test brand' }],
  ['admin_brand_rules', {}],
  ['admin_brand_rule_members', { brand_rule: first, after_barcode: null }],
  ['admin_decide', { submission: first, decision: 'rejected', note: 'No.' }],
  ['admin_reopen', { submission: first }],
  ['admin_retire_rule', { rule: first, note: 'No.' }],
  ['admin_publish_label', { read_id: first, beside_fingerprint: null }],
  ['admin_dismiss_label', { read_id: first, note: 'No.' }],
  ['admin_review_word', { word_key: 'zorblin', word: 'Zorblin', note: null }],
  ['admin_unreview_word', { review: first }],
  ['admin_reviewed_words', {}],
];
const { rows: photos } = await db.query<{ file_path: string }>(
  `select e.file_path from public.submissions s join public.evidence e on e.id = s.evidence_id
   where s.id = $1`,
  [first],
);
const photoPath = photos[0]!.file_path;
for (const [who, token] of [
  ['without a session', null],
  ['a shopper', shopper.token],
  ['another account', other.token],
] as const) {
  const refused = await Promise.all(calls.map(([name, args]) => rpc(token, name, args)));
  check(
    refused.every((r) => r.status === 401 || r.status === 403),
    `${who}: every admin function refuses`,
    refused.map((r, i) => [calls[i]![0], r.status]),
  );
  const service = await Promise.all([
    rpc(token, 'approve_submission', {
      reviewer: owner.id,
      submission: first,
      request_id: crypto.randomUUID(),
      approved: [],
      evidence: {},
      checked: {},
      note: null,
      details: {},
    }),
    rpc(token, 'add_rule', {
      reviewer: owner.id,
      barcode: UNASKED,
      request_id: crypto.randomUUID(),
      approved: [],
      evidence: {},
      checked: {},
      note: null,
      details: {},
    }),
    rpc(token, 'publish_rules', {
      reviewer: owner.id,
      request_id: crypto.randomUUID(),
      based_on: 'x',
      release_format: RELEASE_FORMAT,
      new_version: 'aaaaaaaaaaaaaaaa',
      checked_rules: [],
    }),
    rpc(token, 'release_rules'),
    rpc(token, 'claim_submission_recheck', { submission: first, reviewer: owner.id }),
    rpc(token, 'rules_state', { ingredients: [] }),
  ]);
  check(
    service.every((r) => r.status === 401 || r.status === 403),
    `${who}: what only the function may call refuses`,
    service,
  );
  const functions = await Promise.all(
    ['approve', 'add_rule', 'recheck_rule', 'publish_rules', 'check_again'].map((action) =>
      call(token, { action, submission_id: first, barcode: UNASKED }),
    ),
  );
  check(
    functions.every((r) => r.status === (token === null ? 401 : 403)),
    `${who}: the admin-review function refuses`,
    functions,
  );
  if (token !== null) {
    check(
      !(await photo(token, 'evidence-photos', photoPath)).ok,
      `${who}: the evidence photo can’t be read`,
      photoPath,
    );
  }
}
const asOwnerDirect = await rpc(owner.token, 'approve_submission', {
  reviewer: owner.id,
  submission: first,
  request_id: crypto.randomUUID(),
  approved: [],
  evidence: {},
  checked: {},
  note: null,
  details: {},
});
check(asOwnerDirect.status === 403, 'the owner can’t approve without the function', asOwnerDirect);
const addDirect = await rpc(owner.token, 'add_rule', {
  reviewer: owner.id,
  barcode: UNASKED,
  request_id: crypto.randomUUID(),
  approved: [],
  evidence: {},
  checked: {},
  note: null,
  details: {},
});
check(addDirect.status === 403, 'or write a rule without it', addDirect);

// 2. The queue and the photo

const queue = (await rpc(owner.token, 'admin_queue')).body as { id: string; status: string }[];
check(
  [first, second].every((id) => queue.some((q) => q.id === id && q.status === 'pending')),
  'the owner sees the suggestions',
  queue,
);
const seen = await photo(owner.token, 'evidence-photos', photoPath);
check(
  seen.ok && Buffer.from(seen.bytes).equals(Buffer.from(TINY_JPEG)),
  'the owner sees the evidence photo, with their own session',
  seen.status,
);

// 3. Checking again

interface Detail {
  status: string;
  ai_check: { version: number; review: { title: string }; places: unknown[] } | null;
  ai_check_error: string | null;
  rules: { id: string; status: string }[];
  evidence: {
    id: string;
    kind: string | null;
    file_path: string | null;
    link: string | null;
    note: string | null;
  } | null;
}
const detail = async (id: string) =>
  (await rpc(owner.token, 'admin_submission', { submission: id })).body as Detail;

const again = await call(owner.token, { action: 'check_again', submission_id: first });
const checked = await detail(first);
check(
  again.status === 200 &&
    again.body.outcome === 'checked' &&
    checked.ai_check?.version === 3 &&
    checked.ai_check.places.length > 0 &&
    checked.ai_check.review.title === 'The evidence supports a different rule',
  'a suggestion that was never checked can be, and its check is the mockup’s',
  { again, checked },
);
claudeFails = true;
const failed = await call(owner.token, { action: 'check_again', submission_id: first });
claudeFails = false;
const kept = await detail(first);
check(
  failed.body.outcome === 'failed' &&
    kept.ai_check_error !== null &&
    isDeepStrictEqual(kept.ai_check, checked.ai_check),
  'when Claude fails, the check it had stays, with why',
  { failed, kept: kept.ai_check_error },
);
const { rows: used } = await db.query<{ count: string }>(
  `select count(*) from public.ai_usage where user_id = $1 and action = 'check_again'`,
  [owner.id],
);
check(used[0]!.count === '2', 'each used the owner’s own quota', used);

// 4. Approving

const { body: update } = await rpc(owner.token, 'knowledge_base_update', {
  have: null,
  supported_format: RELEASE_FORMAT,
});
const { release } = readRelease((update as { release: unknown }).release);
if (!release) throw new Error('Publish the ingredient database first (check-knowledge-base.ts).');
const kb = release.knowledgeBase;

interface RuleAnswer {
  id: string;
  status: string;
  scope: SourceRule['scope'];
  scope_id: string;
  market: string;
  ingredient_id: string;
  within_ingredient_id: string | null;
  comes_from: string[];
  evidence_kind: SourceRule['evidence']['kind'];
  evidence_date: string;
  submission_id: string | null;
  labels: { barcode: string; fingerprint: string }[];
  evidence: { link: string | null; note: string | null } | null;
}
const ownerRules = async () => (await rpc(owner.token, 'admin_rules')).body as RuleAnswer[];
const asRule = (r: RuleAnswer): SourceRule => ({
  id: r.id,
  scope: r.scope,
  scopeId: r.scope_id,
  market: r.market,
  ingredient: r.ingredient_id,
  ...(r.within_ingredient_id !== null && { within: r.within_ingredient_id }),
  comesFrom: r.comes_from,
  verifiedLabels: r.labels.map((l) => ({ product: l.barcode, fingerprint: l.fingerprint })),
  evidence: { kind: r.evidence_kind, date: r.evidence_date },
});

/** What the page sends, worked out as the page does. */
async function prepared(
  rules: ApprovalRule[],
  {
    about = first,
    text = LIST,
    existing = null,
    own = null,
    barcode = null,
  }: {
    /** The suggestion. */
    about?: string;
    text?: string;
    existing?: SourceRule | null;
    own?: ApprovalEvidence['own'];
    /** The product, for a rule without a suggestion. */
    barcode?: string | null;
  } = {},
) {
  const suggested = existing === null && barcode === null;
  const label = matchLabel(parseLabel(text), kb);
  const list = { text, fingerprint: labelFingerprint(text) };
  const evidence = { kind: 'manufacturer_statement' as const, date: '2026-10-20', own };
  const active = (await ownerRules()).filter((r) => r.status === 'active').map(asRule);
  const result = checkApproval(
    rules,
    { ...evidence, photo: suggested, link: false, note: false },
    {
      product: { barcode: barcode ?? STORED },
      list,
      label,
      places: labelPlaces(label, kb),
      rules: active.filter((r) =>
        JSON.stringify(label.ingredients).includes(`"ingredientId":"${r.ingredient}"`),
      ),
      kb,
      today: new Date().toISOString().slice(0, 10),
      listChanged: existing !== null,
      existing,
    },
  );
  return {
    request_id: crypto.randomUUID(),
    evidence,
    confirmed: result.rules.map((r) => r.statement),
    opened: true,
    key: approvalKey(
      result,
      list,
      release!.version,
      evidence,
      suggested ? await sentEvidence(about) : null,
      barcode,
    ),
    note: 'Checked the email.',
  };
}
/** The shopper's evidence, as the page has it. */
async function sentEvidence(id: string) {
  const { evidence } = await detail(id);
  if (!evidence) return null;
  const { file_path, link, note } = evidence;
  return { id: evidence.id, file_path, link, note };
}

const ENZYMES: ApprovalRule = {
  ingredient: 'enzymes',
  within: 'cheese',
  comesFrom: ['fermentation_additive'],
};
const approveWith = (id: string, sent: Record<string, unknown>, rules = [ENZYMES]) =>
  call(owner.token, { action: 'approve', submission_id: id, rules, ...sent });

const sent = await prepared([ENZYMES]);
const unticked = await approveWith(first, { ...sent, confirmed: [] });
check(unticked.status === 422, 'a rule isn’t approved until its statement is confirmed', unticked);
const unseen = await approveWith(first, { ...sent, key: `${sent.key} ` });
check(unseen.status === 409, 'or when it isn’t what the owner was looking at', unseen);
const changedRule = await approveWith(first, sent, [{ ...ENZYMES, comesFrom: ['plant'] }]);
check(changedRule.status === 409, 'or when the rule was changed on the way', changedRule);

const otherEvidence = await approveWith(first, {
  ...sent,
  evidence: { ...sent.evidence, own: { link: 'https://example.com/other', note: '' } },
});
check(otherEvidence.status === 409, 'or when the evidence was', otherEvidence);
const othersKey = await approveWith(second, sent);
check(othersKey.status === 409, 'or for another suggestion', othersKey);

const approved = await approveWith(first, sent);
const ruleId = (approved.body.rule_ids as string[] | undefined)?.[0];
const stored = (await ownerRules()).find((r) => r.id === ruleId);
check(
  approved.status === 200 &&
    stored?.status === 'active' &&
    stored.scope_id === STORED &&
    stored.submission_id === first &&
    isDeepStrictEqual(stored.comes_from, ['fermentation_additive']) &&
    stored.labels[0]?.fingerprint === SHOWN,
  'an approved rule is active, for this product and its list',
  { approved, stored },
);
const twice = await approveWith(first, sent);
check(
  twice.status === 200 &&
    twice.body.repeat === true &&
    isDeepStrictEqual(twice.body.rule_ids, [ruleId]),
  'the same approval sent again answers the same, and makes nothing',
  twice,
);
const after = await detail(first);
check(
  after.status === 'approved' && after.evidence?.kind === 'manufacturer_statement',
  'the suggestion is approved, and its evidence has its kind',
  after,
);
const shopperView = await fetch(
  `${api}/rest/v1/submissions?id=eq.${first}&select=status,decision_notes`,
  { headers: headers(shopper.token) },
);
check(
  isDeepStrictEqual(await shopperView.json(), [{ status: 'approved', decision_notes: null }]),
  'the shopper can read that it was, and not the owner’s note',
  shopperView.status,
);
const stale = await approveWith(second, await prepared([ENZYMES], { about: second }));
check(
  stale.status === 422 && String(stale.body.message).includes('already an active rule'),
  'a second rule for the same spot isn’t approved',
  stale,
);

// 5. Undoing, and two approvals for one spot at the same moment

const undone = await rpc(owner.token, 'admin_reopen', { submission: first });
check(
  isDeepStrictEqual(undone.body, { retired: [ruleId] }) &&
    (await detail(first)).status === 'pending',
  'undoing retires the rule, and the suggestion waits again',
  undone,
);
const atOnce = await Promise.all([first, second].map((about) => prepared([ENZYMES], { about })));
const both = await Promise.all([approveWith(first, atOnce[0]!), approveWith(second, atOnce[1]!)]);
const activeNow = (await ownerRules()).filter(
  (r) => r.scope_id === STORED && r.status === 'active',
);
check(
  both.filter((r) => r.status === 200).length === 1 &&
    both.filter((r) => [409, 422].includes(r.status)).length === 1 &&
    activeNow.length === 1,
  'of two approvals for one spot at the same moment, one is stored',
  both,
);
const winner = both[0]!.status === 200 ? first : second;
const loser = winner === first ? second : first;

// 6. The owner's other decisions

const rejected = await rpc(owner.token, 'admin_decide', {
  submission: loser,
  decision: 'rejected',
  note: 'Already known.',
});
check(
  rejected.status === 204 && (await detail(loser)).status === 'rejected',
  'a suggestion is rejected, with why',
  rejected,
);
const direct = await rpc(owner.token, 'admin_decide', {
  submission: loser,
  decision: 'approved',
  note: 'x',
});
check(direct.status === 400, 'but never approved without the engine', direct);

// 7. A changed list: a label photo, then the rule it leaves to check again

const NEW_LIST = LIST.replace('whey', 'sea salt');
const { rows: reads } = await db.query<{ id: string }>(
  `insert into public.label_reads
     (user_id, barcode, outcome, prompt_version, attempts, cost_usd, raw_text, fingerprint,
      photo_path, photo_sha256, confirmed_at)
   values ($1, $2, 'read', '2', '[]', 0, $3, $4, $5, $6, now()) returning id`,
  [shopper.id, STORED, NEW_LIST, labelFingerprint(NEW_LIST), `${STORED}/a.jpg`, 'a'.repeat(64)],
);
const read = reads[0]!.id;
const gone = await rpc(owner.token, 'admin_publish_label', {
  read_id: read,
  beside_fingerprint: SHOWN,
});
check(gone.status === 400, 'a label photo that isn’t in the bucket can’t be published', gone);
const upload = await fetch(`${api}/storage/v1/object/label-photos/${STORED}/a.jpg`, {
  method: 'POST',
  headers: { ...serviceAuth, 'Content-Type': 'image/jpeg' },
  body: new Blob([TINY_JPEG as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }),
});
check(upload.ok, 'the check puts one there', upload.status);
const labelPhoto = await photo(owner.token, 'label-photos', `${STORED}/a.jpg`);
check(
  labelPhoto.ok && !(await photo(shopper.token, 'label-photos', `${STORED}/a.jpg`)).ok,
  'which the owner sees, and a shopper doesn’t',
  labelPhoto.status,
);
const beside = { read_id: read, beside_fingerprint: 'v2:other' };
const moved = await rpc(owner.token, 'admin_publish_label', beside);
check(
  moved.status === 409,
  'a label photo isn’t published beside another list than was shown',
  moved,
);

const FLAVORS: ApprovalRule = {
  ingredient: 'natural_flavors',
  within: null,
  comesFrom: ['plant'],
};
const ready = await prepared([FLAVORS], { about: loser });
const published = await rpc(owner.token, 'admin_publish_label', {
  ...beside,
  beside_fingerprint: SHOWN,
});
check(
  published.status === 200 &&
    (published.body as { rules_to_recheck: number }).rules_to_recheck === 1,
  'publishing one leaves the rule to check again',
  published,
);
await rpc(owner.token, 'admin_reopen', { submission: loser });
const meanwhile = await approveWith(loser, ready, [FLAVORS]);
check(meanwhile.status === 409, 'and an approval from before it is refused', meanwhile);

interface Changes {
  rechecks: { rule_id: string; barcode: string; checked_text: string | null }[];
}
const changes = (await rpc(owner.token, 'admin_label_changes')).body as Changes;
const recheck = changes.rechecks.find((c) => c.barcode === STORED);
check(recheck?.checked_text === LIST, 'the owner sees the list it was checked against', changes);

const row = (await ownerRules()).find((r) => r.id === recheck?.rule_id)!;
const oldEvidence = await call(owner.token, {
  action: 'recheck_rule',
  rule_id: row.id,
  barcode: STORED,
  ...(await prepared([ENZYMES], { text: NEW_LIST, existing: asRule(row) })),
});
check(
  oldEvidence.status === 422,
  'the evidence it had doesn’t count for the new list',
  oldEvidence,
);
const holds = await call(owner.token, {
  action: 'recheck_rule',
  rule_id: row.id,
  barcode: STORED,
  ...(await prepared([ENZYMES], {
    text: NEW_LIST,
    existing: asRule(row),
    own: { link: '', note: 'They wrote again about the new recipe.' },
  })),
});
const left = (await rpc(owner.token, 'admin_label_changes')).body as Changes;
check(
  holds.status === 200 && !left.rechecks.some((c) => c.barcode === STORED),
  'on new evidence it holds again',
  holds,
);

// 8. A release that's published meanwhile

const own = { link: '', note: 'Their site says so.' };
const before = await prepared([FLAVORS], { about: loser, text: NEW_LIST, own });
const flavors = async (releaseVersion: string) => {
  const { approve, rulesState } = supabaseDeps(env);
  const { id, ...evidence } = (await sentEvidence(loser))!;
  return approve({
    reviewer: owner.id,
    submission: loser,
    request_id: before.request_id,
    approved: [{ ingredient: 'natural_flavors', within: null, comes_from: ['plant'] }],
    evidence: before.evidence,
    checked: {
      fingerprint: labelFingerprint(NEW_LIST),
      format: RELEASE_FORMAT,
      release: releaseVersion,
      ingredients: [],
      rules_state: await rulesState([]),
      evidence_id: id,
      evidence,
    },
    note: null,
    details: {},
  });
};
const older = await flavors('older');
check(
  !older.ok && older.code === 'PT409' && older.message.includes('published again'),
  'an approval judged with another release is refused in the database',
  older,
);
const same = await flavors(release.version);
check(same.ok, 'and the same approval with the release phones have is stored', same);

// The service role can't make a rule any other way.
const bypass = await fetch(`${api}/rest/v1/rules?scope_id=eq.${STORED}`, {
  method: 'PATCH',
  headers: { ...serviceAuth, 'Content-Type': 'application/json' },
  body: JSON.stringify({ comes_from: ['slaughter'] }),
});
check(
  bypass.status === 401 || bypass.status === 403,
  'the backend’s own key can’t change a rule',
  bypass.status,
);

// 9. A rule without a suggestion

const asked = async () =>
  ((await rpc(owner.token, 'admin_queue')).body as { id: string; status: string }[]).map((q) => [
    q.id,
    q.status,
  ]);
const queueBefore = await asked();
const foundByName = await rpc(owner.token, 'search_products', { search: 'unasked test biscuits' });
check(
  isDeepStrictEqual((foundByName.body as { barcode: string }[]).map((f) => f.barcode).sort(), [
    UNASKED,
    LOOKALIKE,
  ]),
  'the owner finds products by name',
  foundByName,
);
const lookedUp = await rpc(owner.token, 'lookup_product', { barcode: UNASKED });
check(
  (lookedUp.body as { ingredients: { text: string } | null }).ingredients?.text === LIST,
  'and one by its barcode, with its list',
  lookedUp,
);

const addWith = (barcode: string, what: Record<string, unknown>, rules = [FLAVORS]) =>
  call(owner.token, { action: 'add_rule', barcode, rules, ...what });
const site = { link: 'https://example.com/faq', note: 'Under “Our flavors”.' };
const noEvidence = await addWith(UNASKED, await prepared([FLAVORS], { barcode: UNASKED }));
check(
  noEvidence.status === 422 && String(noEvidence.body.message).includes('No evidence'),
  'a rule without a suggestion needs the owner’s own evidence',
  noEvidence,
);
const written = await prepared([FLAVORS], { barcode: UNASKED, own: site });
const notTicked = await addWith(UNASKED, { ...written, confirmed: [] });
check(notTicked.body.error === 'not_confirmed', 'and its statement confirmed', notTicked);
const notOpened = await addWith(UNASKED, { ...written, opened: false });
check(
  notOpened.body.error === 'not_confirmed',
  'and the evidence opened, when it could be less strict',
  notOpened,
);
const lookalike = await addWith(LOOKALIKE, written);
check(
  lookalike.status === 409,
  'and isn’t stored for another product with the same list',
  lookalike,
);
const otherRule = await addWith(UNASKED, written, [{ ...FLAVORS, comesFrom: ['dairy'] }]);
check(otherRule.status === 409, 'or when the rule was changed on the way', otherRule);

const added = await addWith(UNASKED, written);
const addedId = (added.body.rule_ids as string[] | undefined)?.[0];
const addedRule = (await ownerRules()).find((r) => r.id === addedId);
check(
  added.status === 200 &&
    added.body.repeat === false &&
    addedRule?.status === 'active' &&
    addedRule.scope === 'product' &&
    addedRule.scope_id === UNASKED &&
    addedRule.submission_id === null &&
    isDeepStrictEqual(addedRule.comes_from, ['plant']) &&
    addedRule.labels[0]?.fingerprint === SHOWN &&
    addedRule.evidence?.link === site.link &&
    addedRule.evidence.note === site.note,
  'then it’s active, for that product and its list, on that evidence',
  { added, addedRule },
);
const addedTwice = await addWith(UNASKED, written);
check(
  addedTwice.status === 200 &&
    addedTwice.body.repeat === true &&
    isDeepStrictEqual(addedTwice.body.rule_ids, [addedId]),
  'the same one sent again answers the same, and makes nothing',
  addedTwice,
);
const edited = await addWith(UNASKED, { ...written, note: 'Something else.' });
check(
  edited.status === 409 && String(edited.body.message).includes('stored already'),
  'and one that was changed since says that it’s stored',
  edited,
);
const spotTaken = await addWith(
  UNASKED,
  await prepared([FLAVORS], { barcode: UNASKED, own: site }),
);
check(
  spotTaken.status === 422 && String(spotTaken.body.message).includes('already an active rule'),
  'a second rule for the spot isn’t stored',
  spotTaken,
);

const sameTwice = await prepared([ENZYMES], { barcode: UNASKED, own: site });
const sameAtOnce = await Promise.all([1, 2].map(() => addWith(UNASKED, sameTwice, [ENZYMES])));
check(
  sameAtOnce.every((r) => r.status === 200) &&
    isDeepStrictEqual(sameAtOnce[0]!.body.rule_ids, sameAtOnce[1]!.body.rule_ids) &&
    sameAtOnce.filter((r) => r.body.repeat === false).length === 1,
  'one request sent twice at the same moment is stored once, and both hear of it',
  sameAtOnce,
);
const twoTabs = await Promise.all(
  [1, 2].map(() => prepared([ENZYMES], { barcode: LOOKALIKE, own: site })),
);
const bothTabs = await Promise.all(twoTabs.map((t) => addWith(LOOKALIKE, t, [ENZYMES])));
check(
  bothTabs.filter((r) => r.status === 200).length === 1 &&
    bothTabs.filter((r) => [409, 422].includes(r.status)).length === 1 &&
    (await ownerRules()).filter((r) => r.scope_id === LOOKALIKE).length === 1,
  'of two for one spot at the same moment, one is',
  bothTabs,
);
const { rows: trace } = await db.query<{ link: string; text: string; name: string }>(
  `select e.link, a.details #>> '{list,text}' as text, a.details #>> '{product,name}' as name
   from public.admin_actions a join public.evidence e on e.id::text = a.details #>> '{evidence,id}'
   where a.details -> 'rule_ids' ? $1`,
  [addedId],
);
check(
  isDeepStrictEqual(trace, [{ link: site.link, text: LIST, name: 'Unasked test biscuits' }]),
  'it’s followed back to its evidence, its list and its product in the log',
  trace,
);
check(isDeepStrictEqual(await asked(), queueBefore), 'no suggestion changes', queueBefore);
const { body: unpublished } = await rpc(owner.token, 'knowledge_base_update', {
  have: release.version,
  supported_format: RELEASE_FORMAT,
});
check(
  (unpublished as { changed: boolean }).changed === false,
  'and phones have what they had, until it’s published',
  unpublished,
);

// The same evidence for another of the brand's products, as the page sends it.
const brand = (await rpc(owner.token, 'admin_brand_products', { brand: 'test brand' }))
  .body as BrandProducts;
check(
  [STORED, UNASKED, LOOKALIKE].every((b) => brand.products.some((p) => p.barcode === b)),
  'the owner lists a brand’s products',
  brand.products.map((p) => p.barcode),
);
const allRules = (await rpc(owner.token, 'admin_rules')).body as RuleRow[];
const reused = allRules.find((r) => r.id === addedId)!;
const reusedEvidence = reusableEvidence(reused);
if (typeof reusedEvidence === 'string') throw new Error(reusedEvidence);
const more = candidates(
  reused,
  reusedEvidence,
  brand.products,
  allRules,
  release,
  new Date().toISOString().slice(0, 10),
);
const lookalikeToo = more.find((c) => c.barcode === LOOKALIKE);
const usedAgain =
  lookalikeToo &&
  (await addWith(
    LOOKALIKE,
    {
      request_id: crypto.randomUUID(),
      evidence: reusedEvidence,
      confirmed: lookalikeToo.check.rules.map((r) => r.statement),
      opened: lookalikeToo.check.needsConfirmedEvidence,
      key: lookalikeToo.key,
      note: 'Same evidence.',
    },
    lookalikeToo.check.rules.map((r) => r.rule),
  ));
check(
  lookalikeToo?.state === 'ready' && usedAgain?.status === 200,
  'and uses a rule’s evidence for another of them',
  { state: lookalikeToo?.state, reason: lookalikeToo?.reason, usedAgain },
);

// 10. A word the ingredient database doesn't have, reviewed and put back

const marked = await rpc(owner.token, 'admin_review_word', {
  word_key: 'zorblin',
  word: 'Zorblin',
  note: null,
});
const words = (await rpc(owner.token, 'admin_reviewed_words')).body as {
  id: string;
  word_key: string;
}[];
check(
  marked.status === 204 && words.length === 1 && words[0]!.word_key === 'zorblin',
  'the owner marks a word reviewed',
  [marked, words],
);
const repeated = await rpc(owner.token, 'admin_review_word', {
  word_key: 'zorblin',
  word: 'Zorblin',
});
check(repeated.status === 409, 'once', repeated);
const putBack = await rpc(owner.token, 'admin_unreview_word', { review: words[0]!.id });
const stillReviewed = await rpc(owner.token, 'admin_reviewed_words');
check(putBack.status === 204 && isDeepStrictEqual(stillReviewed.body, []), 'and puts it back', [
  putBack,
  stillReviewed,
]);

// 11. Publishing rules, as the page sends them

const phone = async (have: string) =>
  (
    await rpc(shopper.token, 'knowledge_base_update', {
      have,
      supported_format: RELEASE_FORMAT,
    })
  ).body as { version: string; changed: boolean; release?: unknown };
const rulesNow = async () => (await rpc(owner.token, 'admin_rules')).body as RuleRow[];
const onScreen = async (from: typeof release) => ({
  action: 'publish_rules',
  request_id: crypto.randomUUID(),
  based_on: from.version,
  version: nextRelease(await rulesNow(), from).version,
});

const toPublish = await onScreen(release);
for (const [what, wrong] of [
  ['another release', { based_on: 'ffffffffffffffff' }],
  ['other rules', { version: 'ffffffffffffffff' }],
] as const) {
  const refused = await call(owner.token, {
    ...toPublish,
    ...wrong,
    request_id: crypto.randomUUID(),
  });
  check(
    refused.status === 409 && (await phone(release.version)).changed === false,
    `rules aren’t published from ${what} than on screen`,
    refused,
  );
}
const publishDirect = await rpc(owner.token, 'publish_rules', {
  reviewer: owner.id,
  request_id: crypto.randomUUID(),
  based_on: release.version,
  release_format: RELEASE_FORMAT,
  new_version: toPublish.version,
  checked_rules: [],
});
check(publishDirect.status === 403, 'the owner can’t publish without the function', publishDirect);

const sentTwice = await Promise.all([1, 2].map(() => call(owner.token, toPublish)));
check(
  sentTwice.every((r) => r.status === 200 && r.body.version === toPublish.version) &&
    sentTwice.filter((r) => r.body.repeat === false).length === 1,
  'the owner publishes the active rules, once, though it’s sent twice at the same moment',
  sentTwice,
);
const downloaded = readRelease((await phone(release.version)).release);
const activeIds = (await rulesNow())
  .filter((r) => r.status === 'active')
  .map((r) => r.id)
  .sort();
check(
  downloaded.release?.version === toPublish.version &&
    isDeepStrictEqual(
      downloaded.release.rules.map((r) => r.id),
      activeIds,
    ) &&
    activeIds.includes(addedId!) &&
    isDeepStrictEqual(downloaded.release.knowledgeBase, release.knowledgeBase),
  'a phone downloads them, and reads them, on the ingredient database it had',
  { problems: downloaded.problems, activeIds },
);
const onPhones = downloaded.release ?? release;
const nothingNew = await call(owner.token, await onScreen(onPhones));
check(
  nothingNew.status === 409 && String(nothingNew.body.message).includes('already have'),
  'then there’s nothing more to publish',
  nothingNew,
);
await rpc(owner.token, 'admin_retire_rule', { rule: addedId, note: 'The wrong package.' });
const inTwoTabs = await Promise.all([1, 2].map(() => onScreen(onPhones)));
const raced = await Promise.all(inTwoTabs.map((t) => call(owner.token, t)));
const without = readRelease((await phone(onPhones.version)).release);
check(
  raced
    .map((r) => r.status)
    .sort()
    .join() === '200,409' &&
    without.release !== null &&
    without.release.rules.length === activeIds.length - 1 &&
    !without.release.rules.some((r) => r.id === addedId),
  'of two at the same moment one publishes, and a retired rule is gone from phones',
  { raced, problems: without.problems },
);
const forged = await fetch(`${api}/rest/v1/knowledge_base_releases`, {
  method: 'POST',
  headers: { ...serviceAuth, 'Content-Type': 'application/json' },
  body: JSON.stringify({
    version: 'forged',
    format: RELEASE_FORMAT,
    release: {},
    ingredients: 0,
    rules: 0,
  }),
});
check(
  forged.status === 401 || forged.status === 403,
  'the backend’s own key can’t publish a release by itself',
  forged.status,
);

// 12. Everything is in the log, which the backend's own key can't change

const { rows: log } = await db.query<{ action: string; count: string }>(
  `select action, count(*) from public.admin_actions where admin_id = $1 group by 1 order by 1`,
  [owner.id],
);
check(
  isDeepStrictEqual(Object.fromEntries(log.map((l) => [l.action, Number(l.count)])), {
    add_rule: 4,
    approve: 3,
    check_again: 2,
    publish_label: 1,
    publish_rules: 2,
    recheck_rule: 1,
    reject: 1,
    reopen: 2,
    retire_rule: 1,
    review_word: 1,
    unreview_word: 1,
  }),
  'every action is in the log once',
  log,
);
const tamper = await fetch(`${api}/rest/v1/admin_actions?admin_id=eq.${owner.id}`, {
  method: 'DELETE',
  headers: serviceAuth,
});
check(tamper.status === 401 || tamper.status === 403, 'which nothing can delete', tamper.status);

// So the fingerprint check that follows finds only its own rules.
await db.query('delete from public.rules where scope_id = any ($1)', [
  [STORED, UNASKED, LOOKALIKE],
]);
await db.end();

if (failures > 0) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log('\nAll admin checks passed.');
