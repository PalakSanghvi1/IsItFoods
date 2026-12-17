// Checks a brand rule's members (build plan step 5.6b) end to end, against the real API of a local
// Supabase, with the admin-review function's handler run in Node and this script in the page's place.
// It judges the products and runs an approval with the admin page's own code (apps/admin/src/model),
// so what the page sends and what the function expects can't drift apart:
//
// - the owner writes a brand rule, pages through more than 500 of the brand's products while more
//   are added, and confirms them in batches while an import changes some lists, with one batch and
//   the final approval each sent twice as after a lost answer: each product is stored once, none
//   the owner confirmed is skipped, and none is stored that shouldn't be (one added behind the page,
//   one the rule doesn't take in, those whose list changed)
// - its members reach a release as product rules, and folding a product rule in doesn't change
//   the release's version
// - a member is retired with its exception, an exception retires the members it names, a member is
//   checked again with the brand rule's evidence, and a member can't be retired or checked again as
//   a product rule
// - an approval that lost answers on the way is carried on with, as the page does (step 5.6d)
// - retiring the brand rule at the same moment as a publish: phones get all of its products or none
// - a brand rule whose maker uses several sources and won't say where is No on phones (step 5.7)
// - new and changed products after a real USDA import (step 5.6e): the import says which brand rule
//   has some, the queue finds them, covers one, puts one away until its list changes, makes one an
//   exception, checks a changed one again while it holds its place, and keeps one whose maker changed
//
// CI runs it after check-admin.ts, which publishes the ingredient database's rules.
//
// Usage:
//   npx supabase status -o env > supabase.env
//   npx tsx --env-file=supabase.env scripts/check-brand-rules.ts
//
// It makes accounts and an admin, so never point it at the hosted project.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { isDeepStrictEqual } from 'node:util';
import {
  brotliCompressSync,
  brotliDecompressSync,
  constants as zlibConstants,
  gunzipSync,
  gzipSync,
  inflateSync,
} from 'node:zlib';
import {
  buildRelease,
  checkDigit,
  contentHash,
  draftsKey,
  judgeLabel,
  labelFingerprint,
  matchLabel,
  parseLabel,
  readMember,
  readRelease,
  RELEASE_FORMAT,
  rulesForProduct,
  type KnowledgeBaseRelease,
  type SourceRule,
} from '../packages/engine/src/index.ts';
import type {
  BrandName,
  BrandRuleMember,
  BrandRuleNewsPage,
  BrandRuleRow,
  LookedAt,
  RuleRow,
} from '../apps/admin/src/api/types.ts';
import { countsOf, memberViews, readMemberRow } from '../apps/admin/src/model/brand-cards.ts';
import { isWaiting, newsLines, readNews } from '../apps/admin/src/model/brand-news.ts';
import {
  judgeContext,
  judgeProduct,
  readProducts,
  readyOnes,
  storedRule,
  type Judged,
} from '../apps/admin/src/model/brand-rule.ts';
import {
  approvalOf,
  checkAgain,
  newRun,
  runApproval,
  type Approval,
  type RunRequests,
} from '../apps/admin/src/model/brand-run.ts';
import { everyPage } from '../apps/admin/src/model/in-turns.ts';
import { nextRelease } from '../apps/admin/src/model/publication.ts';
import type { ProductFacts } from '../supabase/functions/admin-review/brand-rules.ts';
import { handleAdminReview, type Deps } from '../supabase/functions/admin-review/handler.ts';
import { supabaseDeps } from '../supabase/functions/admin-review/supabase-rest.ts';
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

// A made-up brand's cheeses: 520 products, with two lists.

const BRAND = 'TEST DAIRY';
const MAKER = 'Test Dairy Inc';
const LISTS = [
  'Wheat flour, cheese (milk, cultures, salt, enzymes), whey, natural flavors.',
  'Crackers: wheat flour, cheese (milk, cultures, salt, enzymes), salt.',
];
const CHANGED_LIST = 'Wheat flour, cheese (pasteurized milk, cultures, salt, enzymes), salt.';
const COUNT = 520;
const code = (n: number) => `00999100${String(n).padStart(6, '0')}`;
const barcodes = Array.from({ length: COUNT }, (_, i) => code((i + 1) * 10));
const RESERVE = barcodes[6]!;
const SMOKED = barcodes[8]!;
// One that stays a member: the first three are those whose list changes after they're stored.
const LEFT_OUT = barcodes[50]!;

async function addProducts(codes: string[], name: (c: string) => string) {
  const texts = codes.map((_, i) => LISTS[i % 2]!);
  await db.query(
    `with added as (
       insert into public.products (barcode, name, brand_name, brand_owner)
       select c, n, $3, $4 from unnest($1::text[], $2::text[]) as t (c, n)
       returning id, barcode)
     insert into public.ingredient_snapshots (product_id, source, source_date, raw_text, fingerprint)
     select a.id, 'usda', '2026-04-01', t.text, t.print
     from added a
     join unnest($1::text[], $5::text[], $6::text[]) as t (c, text, print) on t.c = a.barcode`,
    [codes, codes.map(name), BRAND, MAKER, texts, texts.map((t) => labelFingerprint(t))],
  );
}
await addProducts(barcodes, (c) =>
  c === RESERVE
    ? 'Test Dairy Reserve Cheddar Crackers'
    : c === SMOKED
      ? 'Smoked Gouda Crackers'
      : `Cheese Crackers ${c.slice(-4)}`,
);

/** A newer list for these products, as an import brings it: in place of USDA's list. */
async function importChanges(codes: string[]) {
  await db.query(
    `update public.ingredient_snapshots s
     set source_date = '2026-10-01', raw_text = $2, fingerprint = $3
     from public.products p
     where s.product_id = p.id and s.source = 'usda' and p.barcode = any ($1)`,
    [codes, CHANGED_LIST, labelFingerprint(CHANGED_LIST)],
  );
}

// Who's who, as in check-admin.ts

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
const ownerAccount = { email: `${crypto.randomUUID()}@example.com`, password: crypto.randomUUID() };
const { id: ownerId } = await signUp(ownerAccount);
const shopper = await signUp({});
await db.query('insert into public.admins (user_id) values ($1)', [ownerId]);
const signedIn = await fetch(`${api}/auth/v1/token?grant_type=password`, {
  method: 'POST',
  headers: { apikey: publicKey, 'Content-Type': 'application/json' },
  body: JSON.stringify(ownerAccount),
});
const owner: Person = {
  id: ownerId,
  token: ((await signedIn.json()) as { access_token: string }).access_token,
};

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

const deps: Deps = { ...supabaseDeps(env), checkAgain: null, now: () => new Date() };

interface Timed<T> {
  result: T;
  /** CPU time this process used, in ms: the handler's own work, as the Edge Function's limit counts it. */
  cpuMs: number;
  wallMs: number;
}
/**
 * Times a call to the handler, which runs in this process. While it waits for the database, Node is
 * idle, so the CPU it uses is the handler's own work, parsing and sending included: a stand-in for an
 * Edge Function's CPU limit, which doesn't count waiting (step 5.6c).
 */
async function timed<T>(work: () => Promise<T>): Promise<Timed<T>> {
  const cpu = process.cpuUsage();
  const started = performance.now();
  const result = await work();
  const used = process.cpuUsage(cpu);
  return {
    result,
    cpuMs: Math.round((used.user + used.system) / 1000),
    wallMs: Math.round(performance.now() - started),
  };
}
const median = (values: number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
/** What step 5.6c measured, printed together at the end for the docs. */
const measured: string[] = [];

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

const today = new Date().toISOString().slice(0, 10);
/** The newest release, as a phone that has none downloads it. */
const phone = async () =>
  readRelease(
    (
      (
        await rpc(shopper.token, 'knowledge_base_update', {
          have: null,
          supported_format: RELEASE_FORMAT,
        })
      ).body as { release: unknown }
    ).release,
  ).release!;
let release: KnowledgeBaseRelease = await deps.loadRelease();

// What the page loads
const rulesNow = async () => (await rpc(owner.token, 'admin_rules')).body as RuleRow[];
const cardRow = async (id: string) =>
  ((await rpc(owner.token, 'admin_brand_rules')).body as BrandRuleRow[]).find((b) => b.id === id)!;
const membersOf = async (id: string) =>
  (
    await everyPage(async (after) => {
      const page = (
        await rpc(owner.token, 'admin_brand_rule_members', { brand_rule: id, after_barcode: after })
      ).body as { members: BrandRuleMember[]; next: string | null };
      return { rows: page.members, next: page.next };
    })
  ).map((m) => readMemberRow(m, release.knowledgeBase));

// 1. Nobody else

const refused = await Promise.all(
  ['write_brand_rule', 'store_members', 'activate_members', 'add_exception', 'recheck_member'].map(
    (action) => call(shopper.token, { action }),
  ),
);
check(
  refused.every((r) => r.status === 403),
  'a shopper can’t use the brand rules’ actions',
  refused,
);
const direct = await rpc(owner.token, 'store_brand_rule_members', {
  reviewer: owner.id,
  brand_rule: crypto.randomUUID(),
  checked: {},
  members: [],
  exceptions_seen: [],
  left_out: [],
  dropped: [],
});
check(
  direct.status === 401 || direct.status === 403,
  'the owner can’t store products without the function',
  direct,
);

// 2. Writing the brand rule

const writing = {
  action: 'write_brand_rule',
  request_id: crypto.randomUUID(),
  brand_rule: {
    name: 'Test Dairy',
    brand_texts: ['test dairy'],
    brand_owners: ['test dairy inc'],
    ingredient: 'enzymes',
    within: 'cheese',
    comes_from: ['fermentation_additive'],
  },
  evidence: {
    kind: 'manufacturer_statement',
    date: '2026-12-01',
    link: 'https://example.com/test-dairy',
    note: 'Their consumer team: every cheese they use is made with microbial enzymes.',
  },
  exceptions: [{ words: 'Reserve', why: 'evidence', note: 'The reply names its Reserve line.' }],
};
const written = await call(owner.token, writing);
const brandRuleId = String(written.body.brand_rule_id);
const writtenAgain = await call(owner.token, writing);
check(
  written.status === 200 &&
    written.body.status === 'draft' &&
    writtenAgain.body.repeat === true &&
    writtenAgain.body.brand_rule_id === brandRuleId,
  'the owner writes a brand rule, stored as a draft once, though it’s sent twice',
  [written, writtenAgain],
);
const brand = await cardRow(brandRuleId);
// 3. Every product it takes in, a page at a time, judged as the page judges them

/** What the page shows for these products: those the brand rule could take, and why not the rest. */
async function judge(products: readonly ProductFacts[], row: BrandRuleRow) {
  const context = judgeContext(await rulesNow(), row.id, release, today);
  const judged = readProducts(products, release.knowledgeBase).map((p) =>
    judgeProduct(p, storedRule(row), context),
  );
  return {
    ready: judged.filter((j) => j.state === 'ready'),
    not: Object.fromEntries(
      judged.filter((j) => j.state !== 'ready').map((j) => [j.barcode, j.state]),
    ),
  };
}

const seen: ProductFacts[] = [];
let after: string | null = null;
let pages = 0;
const BEHIND = code(15);
const AHEAD = code(99_990);
do {
  const page = (await rpc(owner.token, 'admin_brand_rule_products', {
    brand_names: ['Test Dairy'],
    after_barcode: after,
    max_rows: 200,
  })) as { status: number; body: { products: ProductFacts[]; next: string | null } };
  seen.push(...page.body.products);
  after = page.body.next;
  pages++;
  // Products added while the owner pages through: one behind the page, one ahead of it.
  if (pages === 1) await addProducts([BEHIND, AHEAD], () => 'Cheese Crackers, new');
} while (after !== null);
const seenCodes = seen.map((p) => p.barcode);
check(
  seenCodes.length === COUNT + 1 &&
    new Set(seenCodes).size === seenCodes.length &&
    seenCodes.includes(AHEAD) &&
    !seenCodes.includes(BEHIND) &&
    isDeepStrictEqual(seenCodes, [...seenCodes].sort()),
  'paging shows each product once, in order, with those added ahead of the page',
  { count: seenCodes.length, pages },
);
const fresh = (await rpc(owner.token, 'admin_brand_rule_products', {
  brand_names: ['test dairy'],
  after_barcode: null,
  max_rows: 500,
})) as { body: { products: ProductFacts[] } };
check(
  fresh.body.products.some((p) => p.barcode === BEHIND),
  'and the one added behind it is there the next time',
  fresh.body.products.length,
);

const shown = await judge(seen, brand);
check(
  shown.ready.length === COUNT && shown.not[RESERVE] === 'not_taken_in',
  'the engine readies each product, apart from the one in the Reserve line it doesn’t take in',
  { ready: shown.ready.length, not: shown.not },
);
const confirmed = [...new Set(shown.ready.map((r) => r.statement))];

// 4. Confirming them, 100 at a time, while an import changes some lists

const batches: Judged[][] = [];
for (let i = 0; i < shown.ready.length; i += 100) batches.push(shown.ready.slice(i, i + 100));
const storedBefore = batches[0]!.slice(0, 3).map((j) => j.barcode);
const changedBefore = batches[3]!.slice(0, 2).map((j) => j.barcode);
const outcomes = new Map<string, string>();
const send = (batch: Judged[]) =>
  call(owner.token, {
    action: 'store_members',
    brand_rule_id: brandRuleId,
    members: batch.map(({ barcode, key }) => ({ barcode, key })),
    confirmed,
    opened: batch.some((j) => j.needsOpened),
  });
const batchTimes: Timed<unknown>[] = [];
for (const [i, batch] of batches.entries()) {
  // After two batches, an import changes three stored products' lists, and two of a batch to come.
  if (i === 2) await importChanges([...storedBefore, ...changedBefore]);
  const time = await timed(() => send(batch));
  const sent = time.result;
  if (sent.status !== 200) throw new Error(`Batch ${i + 1} failed: ${JSON.stringify(sent)}`);
  for (const p of sent.body.products as { barcode: string; outcome: string }[]) {
    outcomes.set(p.barcode, p.outcome);
  }
  if (batch.length === 100) batchTimes.push(time);
}
measured.push(
  `store_members, 100 products, release with no rules: CPU median ${median(
    batchTimes.map((t) => t.cpuMs),
  )} ms, max ${Math.max(...batchTimes.map((t) => t.cpuMs))} ms; wall median ${median(
    batchTimes.map((t) => t.wallMs),
  )} ms, max ${Math.max(...batchTimes.map((t) => t.wallMs))} ms (${batchTimes.length} batches)`,
);
// What the log keeps about one product, for the 5,000 below.
const { rows: sampleDraft } = await db.query<{ details: Record<string, unknown> }>(
  `select details from public.brand_rule_drafts where brand_rule_id = $1 order by barcode limit 1`,
  [brandRuleId],
);
const lost = await send(batches[2]!);
check(
  (lost.body.products as { outcome: string }[]).every((p) => p.outcome === 'again'),
  'a batch sent again after a lost answer finds its drafts',
  lost.body.products,
);
check(
  changedBefore.every((b) => outcomes.get(b) === 'changed') &&
    [...outcomes.values()].filter((o) => o === 'stored').length === COUNT - 2,
  'a batch stores each product, apart from those whose list changed since the owner saw them',
  Object.fromEntries([...outcomes].filter(([, o]) => o !== 'stored')),
);

// 5. Making them all active

const stored = shown.ready.filter((j) => outcomes.get(j.barcode) === 'stored');
const approval = {
  action: 'activate_members',
  brand_rule_id: brandRuleId,
  request_id: crypto.randomUUID(),
  drafts: draftsKey(stored),
  note: 'All of the brand’s cheese crackers.',
};
const wrongKey = await call(owner.token, { ...approval, drafts: draftsKey(stored.slice(1)) });
check(wrongKey.status === 409, 'not when the drafts aren’t those the owner confirmed', wrongKey);
const active = await call(owner.token, approval);
const activeAgain = await call(owner.token, approval);
const ruleIds = (active.body.rule_ids as string[] | undefined) ?? [];
check(
  active.status === 200 &&
    ruleIds.length === COUNT - 5 &&
    isDeepStrictEqual(
      (active.body.refused as { barcode: string; why: string }[]).map((r) => [r.barcode, r.why]),
      storedBefore.map((b) => [b, 'changed']),
    ),
  'making them active leaves out only those whose list changed after they were stored',
  { status: active.status, count: ruleIds.length, refused: active.body.refused },
);
check(
  activeAgain.body.repeat === true && isDeepStrictEqual(activeAgain.body.rule_ids, ruleIds),
  'the approval sent again does nothing more',
  activeAgain.body.repeat,
);
const { rows: perProduct } = await db.query<{ barcode: string; status: string; n: number }>(
  `select r.scope_id as barcode, r.status, count(*)::integer as n from public.rules r
   where r.brand_rule_id = $1 group by 1, 2`,
  [brandRuleId],
);
const expected = stored
  .map((j) => j.barcode)
  .filter((b) => !storedBefore.includes(b))
  .sort();
check(
  perProduct.every((r) => r.n === 1 && r.status === 'active') &&
    isDeepStrictEqual(perProduct.map((r) => r.barcode).sort(), expected),
  'each product the owner confirmed is a member once, and none other is',
  { members: perProduct.length, expected: expected.length },
);
const { rows: logged } = await db.query<{ action: string; members: number; refused: number }>(
  `select action, jsonb_array_length(details -> 'members') as members,
     jsonb_array_length(details -> 'refused') as refused
   from public.admin_actions where brand_rule_id = $1`,
  [brandRuleId],
);
check(
  isDeepStrictEqual(logged, [{ action: 'write_brand_rule', members: COUNT - 5, refused: 3 }]),
  'it’s logged once, with every product it covers and those it left out',
  logged,
);

// 6. Its members reach phones as product rules

const publish = async (from: KnowledgeBaseRelease) => ({
  action: 'publish_rules',
  request_id: crypto.randomUUID(),
  based_on: from.version,
  version: nextRelease(await rulesNow(), from).version,
});
const published = await call(owner.token, await publish(release));
const onPhones = await phone();
const onPhonesMembers = onPhones.rules.filter((r) => ruleIds.includes(r.id));
check(
  published.status === 200 &&
    onPhonesMembers.length === ruleIds.length &&
    onPhonesMembers.every(
      (r) =>
        r.scope === 'product' &&
        r.verifiedLabels.length === 1 &&
        r.verifiedLabels[0]!.product === r.scopeId &&
        !('brandRuleId' in r) &&
        !('brand_rule_id' in r),
    ),
  'the brand rule’s products reach phones, each as a rule for its own product',
  { status: published.status, members: onPhonesMembers.length },
);
release = onPhones;

// Folding a product rule in changes nothing phones get.
const FOLDED = code(99_995);
await addProducts([FOLDED], () => 'Cheese Crackers, folded');
const { rows: brandRow } = await db.query<{ evidence_id: string }>(
  'select evidence_id from public.brand_rules where id = $1',
  [brandRuleId],
);
const { rows: folded } = await db.query<{ id: string }>(
  `with rule as (
     insert into public.rules (scope, scope_id, ingredient_id, within_ingredient_id, comes_from,
       evidence_kind, evidence_date, evidence_id, status, verified_by, verified_at)
     values ('product', $1, 'enzymes', 'cheese', '{fermentation_additive}',
       'manufacturer_statement', '2026-12-01', $2, 'active', $3, now())
     returning id)
   insert into public.rule_labels (rule_id, barcode, fingerprint, list_text)
   select id, $1, $4, $5 from rule
   returning rule_id as id`,
  [FOLDED, brandRow[0]!.evidence_id, owner.id, labelFingerprint(LISTS[1]!), LISTS[1]],
);
const releaseRules = async () =>
  (await db.query<{ rules: SourceRule[] }>('select public.release_rules() as rules')).rows[0]!
    .rules;
const beforeFold = await releaseRules();
await db.query(`update public.rules set brand_rule_id = $1, added_by = 'folded' where id = $2`, [
  brandRuleId,
  folded[0]!.id,
]);
const afterFold = await releaseRules();
check(
  isDeepStrictEqual(beforeFold, afterFold) &&
    buildRelease(release.knowledgeBase, beforeFold).version ===
      buildRelease(release.knowledgeBase, afterFold).version,
  'a product rule folded into the brand rule leaves the release’s version as it was',
  afterFold.length,
);

// 7. One member at a time

const memberOf = async (barcode: string) =>
  (
    await db.query<{ id: string }>(
      `select id from public.rules where brand_rule_id = $1 and scope_id = $2 and status = 'active'`,
      [brandRuleId, barcode],
    )
  ).rows[0]?.id;

const asProductRule = await rpc(owner.token, 'admin_retire_rule', {
  rule: await memberOf(LEFT_OUT),
  note: 'Wrong.',
});
check(
  asProductRule.status === 400 &&
    String((asProductRule.body as { message: string }).message).includes('Test Dairy brand rule'),
  'a member can’t be retired as a product rule, and that says which brand rule it’s in',
  asProductRule,
);
const retiredOne = await rpc(owner.token, 'admin_retire_member', {
  rule: await memberOf(LEFT_OUT),
  note: 'Not one of theirs after all.',
});
const back = await call(owner.token, {
  action: 'store_members',
  brand_rule_id: brandRuleId,
  members: [{ barcode: LEFT_OUT, key: shown.ready.find((j) => j.barcode === LEFT_OUT)!.key }],
  confirmed,
  opened: true,
});
check(
  retiredOne.status === 204 &&
    (back.body.products as { outcome: string }[])[0]?.outcome === 'not_taken_in',
  'a member retired from its brand rule doesn’t come back',
  [retiredOne, back.body],
);

const smoked = await memberOf(SMOKED);
const exception = {
  action: 'add_exception',
  brand_rule_id: brandRuleId,
  request_id: crypto.randomUUID(),
  exception: { words: 'Smoked', why: 'evidence', note: 'Their smoked cheeses use animal rennet.' },
  note: 'From their reply.',
};
const notShown = await call(owner.token, { ...exception, retire: [] });
const excepted = await call(owner.token, { ...exception, retire: [smoked] });
check(
  notShown.status === 409 &&
    excepted.status === 200 &&
    isDeepStrictEqual(excepted.body.retired, [smoked]) &&
    (await memberOf(SMOKED)) === undefined,
  'an exception retires the members it names, once the page has shown them',
  [notShown, excepted],
);

// A member's list changes: it's checked again with the brand rule's evidence.
const CHECKED_AGAIN = barcodes[20]!;
await importChanges([CHECKED_AGAIN]);
const again = (await deps.loadRule((await memberOf(CHECKED_AGAIN))!))!;
const asRule = await call(owner.token, {
  action: 'recheck_rule',
  rule_id: again.id,
  barcode: CHECKED_AGAIN,
  request_id: crypto.randomUUID(),
  evidence: { kind: 'manufacturer_statement', date: today, own: { link: '', note: 'New.' } },
  confirmed: [],
  opened: true,
  key: '',
  note: null,
});
check(asRule.status === 422, 'a member isn’t checked again as a product rule', asRule);
const view = memberViews(
  await membersOf(brandRuleId),
  await cardRow(brandRuleId),
  await rulesNow(),
  release,
  today,
).find((m) => m.barcode === CHECKED_AGAIN);
const { recheck } = view ?? {};
const rechecked =
  recheck?.problems.length === 0 &&
  (await call(owner.token, {
    action: 'recheck_member',
    rule_id: again.id,
    request_id: crypto.randomUUID(),
    confirmed: [recheck.statement],
    opened: true,
    key: recheck.key,
    note: 'Same maker, new recipe.',
  }));
const { rows: label } = await db.query<{ fingerprint: string; same: boolean }>(
  `select l.fingerprint, r.evidence_id = b.evidence_id as same
   from public.rules r join public.rule_labels l on l.rule_id = r.id
   join public.brand_rules b on b.id = r.brand_rule_id
   where r.id = $1`,
  [again.id],
);
check(
  rechecked !== false &&
    rechecked.status === 200 &&
    view?.changed === true &&
    isDeepStrictEqual(label, [{ fingerprint: labelFingerprint(CHANGED_LIST), same: true }]),
  'a member whose list changed is checked again with the brand rule’s own evidence',
  { view: view && { changed: view.changed, recheck }, rechecked, label },
);

// 8. Retiring the brand rule at the same moment as a publish

const { rows: activeMembers } = await db.query<{ id: string }>(
  `select id from public.rules where brand_rule_id = $1 and status = 'active'`,
  [brandRuleId],
);
const toPublish = await publish(release);
const [raced, retiredAll] = await Promise.all([
  call(owner.token, toPublish),
  rpc(owner.token, 'admin_retire_brand_rule', {
    brand_rule: brandRuleId,
    note: 'They changed supplier.',
  }),
]);
const latest = await phone();
const membersOnPhones = latest.rules.filter((r) => activeMembers.some((m) => m.id === r.id)).length;
check(
  retiredAll.status === 200 &&
    ((raced.status === 200 && membersOnPhones === activeMembers.length) ||
      (raced.status === 409 && latest.version === release.version)),
  'a publish at the same moment as retiring the brand rule sends phones all of its products or none',
  { publish: raced.status, retire: retiredAll, onPhones: membersOnPhones },
);
const { rows: left } = await db.query<{ n: number }>(
  `select count(*)::integer as n from public.rules where brand_rule_id = $1 and status = 'active'`,
  [brandRuleId],
);
const { rows: retiredLog } = await db.query<{ n: number }>(
  `select jsonb_array_length(details -> 'rule_ids') as n from public.admin_actions
   where brand_rule_id = $1 and action = 'retire_brand_rule'`,
  [brandRuleId],
);
check(
  left[0]!.n === 0 && retiredLog[0]?.n === activeMembers.length,
  'retiring the brand rule retired every product it covered, at once',
  { left, retiredLog },
);
const afterRace = await phone();
const republished = await call(owner.token, await publish(afterRace));
const final = await phone();
check(
  republished.status === 200 && !final.rules.some((r) => activeMembers.some((m) => m.id === r.id)),
  'and once it’s published, phones have none of them',
  republished.status,
);

// 9. An approval that stops on the way, as the page runs it and carries on with it (step 5.6d)

const SMALL = Array.from({ length: 130 }, (_, i) => `00999300${String(i).padStart(6, '0')}`);
await db.query(
  `with added as (
     insert into public.products (barcode, name, brand_name, brand_owner)
     select c, 'Small Dairy cheese crackers ' || right(c, 3), 'SMALL DAIRY', 'Small Dairy Inc'
     from unnest($1::text[]) c
     returning id, barcode)
   insert into public.ingredient_snapshots (product_id, source, source_date, raw_text, fingerprint)
   select id, 'usda', '2026-04-01', $2, $3 from added`,
  [SMALL, LISTS[1], labelFingerprint(LISTS[1]!)],
);
release = await phone();
const names = (await rpc(owner.token, 'admin_brand_names', { search: 'small dai' }))
  .body as BrandName[];
check(
  isDeepStrictEqual(
    names.map(({ brand: name, maker, products }) => [name, maker, products]),
    [['small dairy', 'small dairy inc', SMALL.length]],
  ),
  'the brand’s names are found, with their makers and how many products each has',
  names,
);

/** The page's requests. Each action's nth one, counted over every try, loses its answer. */
const lose = new Map([
  ['write_brand_rule', 1],
  ['store_members', 4],
  ['activate_members', 1],
]);
const made = new Map<string, number>();
async function asPage<T>(action: string, sent: object): Promise<T> {
  const nth = (made.get(action) ?? 0) + 1;
  made.set(action, nth);
  const answer = await call(owner.token, { action, ...sent });
  if (answer.status !== 200) {
    throw Object.assign(new Error(JSON.stringify(answer.body)), {
      refused: answer.status === 409 || answer.status === 422,
    });
  }
  if (lose.get(action) === nth) throw new Error(`lost ${action}`);
  return answer.body as T;
}
const requests: RunRequests = {
  write: (sent) => asPage('write_brand_rule', sent),
  store: (sent) => asPage('store_members', sent),
  activate: (sent) => asPage('activate_members', sent),
  drafts: async (id) =>
    (
      await rpc(owner.token, 'admin_brand_rule_drafts', {
        brand_rule: id,
        release_format: RELEASE_FORMAT,
      })
    ).body as { barcode: string }[],
  drop: async (id, dropped) =>
    (await rpc(owner.token, 'admin_drop_brand_rule_drafts', { brand_rule: id, barcodes: dropped }))
      .body,
  putAway: async (id, products) => {
    const answer = await rpc(owner.token, 'admin_put_away_products', { brand_rule: id, products });
    if (answer.status !== 200) throw new Error(JSON.stringify(answer.body));
    return answer.body as { changed: string[] };
  },
};
const smallProducts = (
  (await rpc(owner.token, 'admin_brand_rule_products', {
    brand_names: ['small dairy'],
    after_barcode: null,
    max_rows: 500,
  })) as { body: { products: ProductFacts[] } }
).body.products;
const smallRule = {
  name: 'Small Dairy',
  rule: {
    ...storedRule(brand).rule,
    brandTexts: ['small dairy'],
    brandOwners: ['small dairy inc'],
    exceptions: [],
  },
  evidence: storedRule(brand).evidence,
};
const smallReady = async (id: string | null): Promise<Judged[]> => {
  const context = judgeContext(await rulesNow(), id, release, today);
  return readyOnes(
    readProducts(smallProducts, release.knowledgeBase).map((p) =>
      judgeProduct(p, smallRule, context),
    ),
  );
};
const smallShown = await smallReady(null);
const smallApproval = (chosen: Judged[]): Approval => ({
  stated: smallRule,
  exceptions: [],
  chosen,
  leftOut: smallShown.filter((j) => !chosen.includes(j)).map((j) => j.barcode),
  opened: true,
  note: null,
});
const run = newRun(null, () => crypto.randomUUID());
const tries: string[] = [];
let finished = null;
// The last try has one product fewer than the one before stored, which isn't made active then.
for (const ticked of [
  smallShown.slice(2),
  smallShown.slice(2),
  smallShown.slice(3),
  smallShown.slice(3),
]) {
  try {
    finished = await runApproval(smallApproval(ticked), run, requests, {
      id: () => crypto.randomUUID(),
      progress: () => {},
      stopped: () => false,
    });
    tries.push('done');
  } catch (e) {
    const { covered, drafts } = countsOf(run.brandRuleId ?? '', await rulesNow());
    tries.push(
      `${e instanceof Error ? e.message : String(e)}, ${drafts} stored, ${covered} covered`,
    );
  }
}
const smallMembers = await membersOf(run.brandRuleId ?? '');
const smallRow = await cardRow(run.brandRuleId ?? '');
check(
  isDeepStrictEqual(tries, [
    'lost write_brand_rule, 0 stored, 0 covered',
    'lost store_members, 128 stored, 0 covered',
    'lost activate_members, 0 stored, 127 covered',
    'done',
  ]) &&
    finished?.covered === 127 &&
    finished.not.length === 0 &&
    isDeepStrictEqual(
      smallMembers.map((m) => m.product.barcode),
      smallShown
        .slice(3)
        .map((j) => j.barcode)
        .sort(),
    ) &&
    smallRow.status === 'active' &&
    isDeepStrictEqual(
      smallRow.exceptions.map((x) => x.barcode).sort(),
      smallShown
        .slice(0, 3)
        .map((j) => j.barcode)
        .sort(),
    ),
  'an approval that lost three answers is finished by trying again: nothing counts before the last step, or twice',
  { tries, finished, members: smallMembers.length, exceptions: smallRow.exceptions.length },
);
const smallRetired = await rpc(owner.token, 'admin_retire_brand_rule', {
  brand_rule: run.brandRuleId,
  note: 'Only a check.',
});
check(smallRetired.status === 200, 'and it’s retired', smallRetired);

// A maker that uses several sources and won't say which product has which (step 5.7): written, approved
// and published with the page's own code, it's No on phones, where leaving them open is Can't confirm.

const inMix = smallProducts.slice(0, 3);
const vegetarian = (from: KnowledgeBaseRelease) =>
  inMix.map(({ barcode }) => {
    const rules = rulesForProduct(from.rules, { barcode }, labelFingerprint(LISTS[1]!));
    const label = matchLabel(parseLabel(LISTS[1]!), from.knowledgeBase);
    return judgeLabel(label, { diet: 'vegetarian' }, rules, from.knowledgeBase).verdict;
  });
for (const usesAll of [false, true]) {
  const mix = {
    ...smallRule,
    rule: {
      ...smallRule.rule,
      comesFrom: ['slaughter', 'fermentation_additive'],
      ...(usesAll && { usesAll: true as const }),
    },
  };
  const context = judgeContext(await rulesNow(), null, release, today);
  const chosen = readyOnes(
    readProducts(inMix, release.knowledgeBase).map((p) => judgeProduct(p, mix, context)),
  );
  const mixRun = newRun(null, () => crypto.randomUUID());
  const covered = await runApproval(
    { stated: mix, exceptions: [], chosen, leftOut: [], opened: true, note: null },
    mixRun,
    requests,
    { id: () => crypto.randomUUID(), progress: () => {}, stopped: () => false },
  );
  const id = mixRun.brandRuleId ?? '';
  const card = storedRule(await cardRow(id)).rule.usesAll ?? false;
  const sentMix = await call(owner.token, await publish(await phone()));
  // As the page loads it again once it's published: the next one is judged with this release.
  release = await phone();
  const verdicts = vegetarian(release);
  check(
    covered?.covered === inMix.length &&
      card === usesAll &&
      sentMix.status === 200 &&
      verdicts.every((v) => v === (usesAll ? 'no' : 'cant_confirm')),
    usesAll
      ? 'a brand whose maker uses animal and microbial enzymes, and won’t say where, is No on phones'
      : 'a brand whose enzymes could be either is Can’t confirm on phones',
    { covered, card, published: sentMix, verdicts },
  );
  await rpc(owner.token, 'admin_retire_brand_rule', { brand_rule: id, note: 'Only a check.' });
}
await call(owner.token, await publish(await phone()));

// 10. New and changed products after an import (step 5.6e), found, covered and put away with the page's
//     own code. The imports are the real script's, from files in USDA's format.

const NEWS = 'NEWS DAIRY';
const NEWS_MAKER = 'News Dairy Inc';
const CHEESE = 'Pasteurized milk, cheese cultures, salt, enzymes.';
const CHEESE_NOW = 'Pasteurized milk, cheese cultures, salt, enzymes, annatto (color).';
const BUTTER = 'Cream, salt.';
const newsCode = (n: number) => {
  const digits = `0099940000${n}`;
  return digits + checkDigit(digits);
};
const stored14 = (n: number) => newsCode(n).padStart(14, '0');
const food = (
  n: number,
  name: string,
  ingredients = CHEESE,
  more: Record<string, string> = {},
) => ({
  fdcId: 900_000 + n,
  gtinUpc: newsCode(n),
  description: name,
  brandName: NEWS,
  brandOwner: NEWS_MAKER,
  ingredients,
  marketCountry: 'United States',
  modifiedDate: '4/1/2026',
  ...more,
});
/** Runs `npm run usda:import` on these, and gives what it printed. */
function usdaImport(foods: object[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'news-'));
  try {
    const file = join(dir, 'foods.json');
    writeFileSync(file, JSON.stringify({ BrandedFoods: foods }));
    const ran = spawnSync(process.execPath, [...process.execArgv, 'scripts/usda-import.ts', file], {
      encoding: 'utf8',
    });
    if (ran.status !== 0) throw new Error(`The import failed: ${ran.stderr}`);
    return ran.stdout;
  } finally {
    rmSync(dir, { recursive: true });
  }
}
const [COLBY, GOUDA, SWISS, BUTTERY, FETA, BRIE, CURDS] = [1, 2, 3, 4, 5, 6, 7];
const before = [
  food(COLBY!, 'Colby'),
  food(GOUDA!, 'Gouda'),
  food(SWISS!, 'Swiss'),
  food(BUTTERY!, 'Salted Butter', BUTTER),
];
usdaImport(before);

release = await phone();
const newsRule = {
  name: 'News Dairy',
  rule: {
    ...storedRule(brand).rule,
    brandTexts: ['news dairy'],
    brandOwners: ['news dairy inc'],
    within: undefined,
    exceptions: [],
  },
  evidence: storedRule(brand).evidence,
};
delete newsRule.rule.within;
const turnsHere = {
  pause: () => Promise.resolve(),
  now: () => performance.now(),
  stopped: () => false,
};
const runHooks = { id: () => crypto.randomUUID(), progress: () => {}, stopped: () => false };
const firstOnes = readyOnes(
  readProducts(
    await deps.loadBrandProducts([COLBY!, GOUDA!, SWISS!].map(stored14), true),
    release.knowledgeBase,
  ).map((p) => judgeProduct(p, newsRule, judgeContext([], null, release, today))),
);
const newsRun = newRun(null, () => crypto.randomUUID());
const first = await runApproval(
  approvalOf({
    stated: newsRule,
    exceptions: [],
    chosen: firstOnes,
    notTicked: [],
    inUse: false,
    opened: true,
    note: '',
  }),
  newsRun,
  requests,
  runHooks,
);
const newsId = newsRun.brandRuleId ?? '';
await call(owner.token, await publish(await phone()));

/** What the queue reads, and what it records as not having the ingredient. */
let newsPages = 0;
async function queueReads(judged = 'this engine') {
  release = await phone();
  const row = await cardRow(newsId);
  const rules = await rulesNow();
  const context = judgeContext(rules, newsId, release, today);
  const { news, notAtSpot } = await readNews(
    storedRule(row),
    context,
    async (after) => {
      newsPages++;
      return (
        await rpc(owner.token, 'admin_brand_rule_news', {
          brand_rule: newsId,
          judged_with: judged,
          after_barcode: after,
          // A page for each product or two, so paging is checked too.
          max_rows: 2,
        })
      ).body as BrandRuleNewsPage;
    },
    turnsHere,
  );
  if (notAtSpot.length > 0) {
    await rpc(owner.token, 'admin_note_not_at_spot', {
      brand_rule: newsId,
      judged_with: judged,
      products: notAtSpot,
    });
  }
  const ready = readyOnes(news.products.map((p) => judgeProduct(p, storedRule(row), context)));
  const members = memberViews(news.members, row, rules, release, today);
  return { row, news, notAtSpot, ready, members, lines: newsLines(news, storedRule(row).rule) };
}
const barcodesOf = (these: { barcode: string }[]) => these.map((t) => t.barcode).sort();
const looked = (these: LookedAt[]) => these.map((t) => t.barcode);

const quiet = usdaImport(before);
const atFirst = await queueReads();
const atFirstAgain = await queueReads();
check(
  first.covered === 3 &&
    quiet.includes('Brand rules with new products: none of') &&
    !isWaiting(atFirst.news) &&
    isDeepStrictEqual(looked(atFirst.notAtSpot), [stored14(BUTTERY!)]) &&
    atFirstAgain.notAtSpot.length === 0,
  'a brand rule with nothing new has no card, and a product without the ingredient is read once',
  {
    first,
    quiet: quiet.slice(-200),
    lines: atFirst.lines,
    notAtSpot: [atFirst.notAtSpot, atFirstAgain.notAtSpot],
  },
);
check(
  isDeepStrictEqual(looked((await queueReads('another engine')).notAtSpot), [stored14(BUTTERY!)]),
  'and again when the engine or the ingredient database is another',
  null,
);

// An import brings three new cheeses, another list for one it covers, and another maker for one.
const after2 = [
  food(COLBY!, 'Colby'),
  food(GOUDA!, 'Gouda', CHEESE_NOW, { modifiedDate: '10/1/2026' }),
  food(SWISS!, 'Swiss', CHEESE, { brandOwner: 'Another Dairy LLC' }),
  food(BUTTERY!, 'Salted Butter', BUTTER),
  food(FETA!, 'Feta'),
  food(BRIE!, 'Brie'),
  food(CURDS!, 'Curds'),
];
const imported = usdaImport(after2);
const LINES = [
  'Could cover 3 new products',
  '1 product’s list changed',
  '1 product it wouldn’t take in any more',
];
check(
  imported.includes('Brand rules with new products: 1 of') &&
    imported.includes(
      'News Dairy: could cover 3 new products, 1 product’s list changed, 1 product it wouldn’t take in any more',
    ),
  'the import ends by saying which brand rules have products to look at',
  imported.slice(-500),
);
newsPages = 0;
const found = await queueReads();
const held = await db.query<{ status: string; stale: boolean }>(
  `select r.status, l.fingerprint <> $2 as stale from public.rules r
   join public.rule_labels l on l.rule_id = r.id where r.brand_rule_id = $1 and r.scope_id = $3`,
  [newsId, labelFingerprint(CHEESE_NOW), stored14(GOUDA!)],
);
check(
  newsPages > 2 &&
    isDeepStrictEqual(found.lines, LINES) &&
    isDeepStrictEqual(barcodesOf(found.ready), [FETA!, BRIE!, CURDS!].map(stored14).sort()) &&
    isDeepStrictEqual(
      found.members.map((m) => [m.barcode, m.changed, m.notTakenIn !== null]).sort(),
      [
        [stored14(GOUDA!), true, false],
        [stored14(SWISS!), false, true],
      ],
    ),
  'the queue finds them, page after page',
  { pages: newsPages, lines: found.lines, ready: barcodesOf(found.ready) },
);
check(
  isDeepStrictEqual(held.rows, [{ status: 'active', stale: true }]),
  'and the product whose list changed holds its place meanwhile, checked against its old list',
  held.rows,
);

// "Not this one" for the curds, the feta covered, and the brie not ticked.
const shownAs = (n: number) => found.ready.find((j) => j.barcode === stored14(n))!;
const notThisOne = await call(owner.token, {
  action: 'add_exception',
  brand_rule_id: newsId,
  request_id: crypto.randomUUID(),
  exception: { barcode: stored14(CURDS!), why: 'evidence', note: 'The reply leaves curds out.' },
  retire: [],
  note: null,
});
const more = await runApproval(
  // As the page makes it from what's ticked and what isn't.
  approvalOf({
    stated: storedRule(found.row),
    exceptions: [],
    chosen: [shownAs(FETA!)],
    notTicked: [shownAs(BRIE!)],
    inUse: true,
    opened: true,
    note: '',
  }),
  newRun(newsId, () => crypto.randomUUID()),
  requests,
  runHooks,
);
const covered = await queueReads();
check(
  notThisOne.status === 200 &&
    more.covered === 1 &&
    more.putAway === 1 &&
    more.stillWaiting === 0 &&
    covered.ready.length === 0 &&
    covered.news.putAway === 1 &&
    isDeepStrictEqual(covered.lines, LINES.slice(1)),
  'one is made an exception, one is covered from the queue, and one that isn’t ticked is put away',
  { notThisOne, more, lines: covered.lines, putAway: covered.news.putAway },
);

// The changed one is checked again with the brand rule's evidence, and the other maker's is kept.
const gouda = covered.members.find((m) => m.barcode === stored14(GOUDA!))!;
const checkedNow = await checkAgain(
  [
    {
      ruleId: gouda.ruleId,
      title: gouda.title,
      statement: gouda.recheck?.statement ?? '',
      needsOpened: gouda.recheck?.needsOpened ?? false,
      key: gouda.recheck?.key ?? '',
    },
  ],
  new Map(),
  (sent) => asPage('recheck_member', sent),
  runHooks,
);
const swiss = covered.news.members.find((m) => m.facts.barcode === stored14(SWISS!))!;
const kept = await rpc(owner.token, 'admin_keep_member', {
  rule: swiss.rule_id,
  facts_key: swiss.facts_key,
});
const settled = await queueReads();
check(
  checkedNow.checked === 1 &&
    kept.status === 204 &&
    !isWaiting(settled.news) &&
    !usdaImport(after2).includes('News Dairy:'),
  'the changed one is checked again, the other maker’s is kept, and nothing is left to look at',
  { checkedNow, kept, lines: settled.lines },
);
const sentNews = await call(owner.token, await publish(await phone()));
const onPhone = (await phone()).rules.filter((r) =>
  [COLBY!, GOUDA!, SWISS!, FETA!, BRIE!, CURDS!].some((n) => r.scopeId === stored14(n)),
);
check(
  sentNews.status === 200 &&
    isDeepStrictEqual(
      onPhone.map((r) => [r.scopeId, r.verifiedLabels[0]?.fingerprint]).sort(),
      [
        [stored14(COLBY!), labelFingerprint(CHEESE)],
        [stored14(GOUDA!), labelFingerprint(CHEESE_NOW)],
        [stored14(SWISS!), labelFingerprint(CHEESE)],
        [stored14(FETA!), labelFingerprint(CHEESE)],
      ].sort(),
    ),
  'phones get the one covered from the queue, and the one checked again with its new list',
  onPhone,
);

// What was put away comes back with another list, and an exception's product when it's taken out.
const brieNow = after2.map((f) =>
  f.fdcId === 900_000 + BRIE! ? { ...f, ingredients: CHEESE_NOW, modifiedDate: '11/1/2026' } : f,
);
const backAgain = usdaImport(brieNow);
const brieBack = await queueReads();
const curds = (await cardRow(newsId)).exceptions.find((x) => x.barcode === stored14(CURDS!))!;
const takenOut = await rpc(owner.token, 'admin_remove_brand_rule_exception', {
  exception_id: curds.id,
  note: 'The maker says curds too.',
});
const curdsBack = await queueReads();
check(
  backAgain.includes('News Dairy: could cover 1 new product') &&
    isDeepStrictEqual(barcodesOf(brieBack.ready), [stored14(BRIE!)]) &&
    takenOut.status === 204 &&
    isDeepStrictEqual(barcodesOf(curdsBack.ready), [BRIE!, CURDS!].map(stored14).sort()),
  'one put away is back once its list changes, and an exception taken out puts its product back',
  { ready: [barcodesOf(brieBack.ready), barcodesOf(curdsBack.ready)], takenOut },
);
const { rows: newsLog } = await db.query<{ action: string; n: number }>(
  `select action, count(*)::integer as n from public.admin_actions where brand_rule_id = $1
   group by action order by action`,
  [newsId],
);
check(
  isDeepStrictEqual(
    newsLog.map((l) => [l.action, l.n]),
    [
      ['add_exception', 1],
      ['add_members', 1],
      ['keep_member', 1],
      ['put_away_products', 1],
      ['recheck_member', 1],
      ['remove_exception', 1],
      ['write_brand_rule', 1],
    ],
  ),
  'and each thing the owner did is in the log once',
  newsLog,
);
await rpc(owner.token, 'admin_retire_brand_rule', { brand_rule: newsId, note: 'Only a check.' });
await call(owner.token, await publish(await phone()));

// 11. A brand rule with 5,000 products (step 5.6c): made active through admin-review, published, and
//     downloaded and read as a phone does, with what each takes in time and space.

const SCALE = 5_000;
/** A batch stored once the 5,000 are published, when every request loads a release that big. */
const EXTRA = 100;
const ITEMS = [
  'paprika',
  'wheat flour',
  'cheese (milk, cultures, salt, enzymes)',
  'whey',
  'natural flavors',
  'salt',
  'sugar',
  'corn starch',
];
/** The nth order of ITEMS: each product its own list, all with the same ingredients. */
function scaleList(n: number): string {
  const pool = [...ITEMS];
  const order: string[] = [];
  let rest = n;
  while (pool.length > 0) {
    let ways = 1;
    for (let k = 2; k < pool.length; k++) ways *= k;
    order.push(pool.splice(Math.floor(rest / ways), 1)[0]!);
    rest %= ways;
  }
  const text = `${order.join(', ')}.`;
  return text[0]!.toUpperCase() + text.slice(1);
}
const scaleCodes = Array.from(
  { length: SCALE + EXTRA },
  (_, i) => `00999200${String(i).padStart(6, '0')}`,
);
const scaleLists = scaleCodes.map((_, i) => scaleList(i));
const scalePrints = scaleLists.map((text) => labelFingerprint(text));
release = await phone();
const baseRules = release.rules.length;
const scaleRead = scaleLists.map((text, i) =>
  readMember(
    {
      facts: { barcode: scaleCodes[i]! },
      product: { barcode: scaleCodes[i]! },
      list: { text, fingerprint: scalePrints[i]! },
    },
    release.knowledgeBase,
  ).ingredients.join(),
);
check(
  new Set(scalePrints).size === scaleCodes.length && new Set(scaleRead).size === 1,
  `each of the ${scaleCodes.length} products has its own list, with the same ingredients`,
  { lists: new Set(scalePrints).size, ingredientSets: [...new Set(scaleRead)].slice(0, 3) },
);
const scaleIngredients = scaleRead[0]!.split(',');

const scaleWritten = await call(owner.token, {
  ...writing,
  request_id: crypto.randomUUID(),
  brand_rule: {
    ...writing.brand_rule,
    name: 'Scale Dairy',
    brand_texts: ['scale dairy'],
    brand_owners: ['scale dairy inc'],
  },
  exceptions: [],
});
const scaleId = String(scaleWritten.body.brand_rule_id);
await db.query(
  `with added as (
     insert into public.products (barcode, name, brand_name, brand_owner)
     select c, 'Scale Dairy cheese crackers ' || right(c, 4), 'SCALE DAIRY', 'Scale Dairy Inc'
     from unnest($1::text[]) c
     returning id, barcode)
   insert into public.ingredient_snapshots (product_id, source, source_date, raw_text, fingerprint)
   select a.id, 'usda', '2026-04-01', t.text, t.print
   from added a join unnest($1::text[], $2::text[], $3::text[]) as t (c, text, print) on t.c = a.barcode`,
  [scaleCodes, scaleLists, scalePrints],
);

// Space, measured with each table rewritten compactly (VACUUM FULL), so free space that earlier checks
// left can't hide growth.
const TABLES = [
  'rules',
  'rule_labels',
  'brand_rule_drafts',
  'admin_actions',
  'evidence',
  'knowledge_base_releases',
];
interface Size {
  heap: number;
  indexes: number;
  /** TOAST, and the free space and visibility maps. */
  other: number;
}
async function sizes(): Promise<{ tables: Record<string, Size>; database: number }> {
  await db.query(`vacuum full ${TABLES.map((t) => `public.${t}`).join(', ')}`);
  const { rows } = await db.query<{ name: string; heap: string; indexes: string; whole: string }>(
    `select t as name, pg_relation_size(r.c) as heap, pg_indexes_size(r.c) as indexes,
       pg_table_size(r.c) as whole
     from unnest($1::text[]) t, lateral (select ('public.' || t)::regclass as c) r`,
    [TABLES],
  );
  const { rows: db1 } = await db.query<{ size: string }>(
    'select pg_database_size(current_database()) as size',
  );
  return {
    tables: Object.fromEntries(
      rows.map((r) => [
        r.name,
        {
          heap: Number(r.heap),
          indexes: Number(r.indexes),
          other: Number(r.whole) - Number(r.heap),
        },
      ]),
    ),
    database: Number(db1[0]!.size),
  };
}
const kb = (bytes: number) => `${(bytes / 1024).toFixed(0)} KB`;
const total = (s: Size) => s.heap + s.indexes + s.other;
function growth(from: Awaited<ReturnType<typeof sizes>>, to: Awaited<ReturnType<typeof sizes>>) {
  return TABLES.map((t) => {
    const a = from.tables[t]!;
    const b = to.tables[t]!;
    return `${t} ${kb(total(b) - total(a))} (heap ${kb(b.heap - a.heap)}, indexes ${kb(
      b.indexes - a.indexes,
    )}, TOAST ${kb(b.other - a.other)})`;
  }).join('; ');
}
const sizesBefore = await sizes();

// 5,000 drafts, stored as admin-review's batches store them (5.6b times those 100 at a time above),
// each with what the log keeps about a real one.
const scaleKeys = scaleCodes.slice(0, SCALE).map((c) => contentHash(`key ${c}`));
await db.query(
  `with drafted as (
     insert into public.rules (scope, scope_id, market, ingredient_id, within_ingredient_id,
       comes_from, evidence_kind, evidence_date, evidence_id, status, verified_by, brand_rule_id,
       added_by)
     select 'product', c, b.market, b.ingredient_id, b.within_ingredient_id, b.comes_from,
       b.evidence_kind, b.evidence_date, b.evidence_id, 'draft', $2, b.id, 'approved'
     from unnest($1::text[]) c cross join public.brand_rules b
     where b.id = $3
     returning id, scope_id),
   labels as (
     insert into public.rule_labels (rule_id, barcode, fingerprint, list_text)
     select d.id, d.scope_id, t.print, t.text
     from drafted d join unnest($1::text[], $4::text[], $5::text[]) t (c, text, print)
       on t.c = d.scope_id)
   insert into public.brand_rule_drafts
     (rule_id, brand_rule_id, barcode, key, release, ingredients, rules_state, details)
   select d.id, $3, d.scope_id, t.key, $6, $7, public.rules_state($7),
     jsonb_set($8::jsonb, '{key}', to_jsonb(t.key))
   from drafted d join unnest($1::text[], $9::text[]) t (c, key) on t.c = d.scope_id`,
  [
    scaleCodes.slice(0, SCALE),
    owner.id,
    scaleId,
    scaleLists.slice(0, SCALE),
    scalePrints.slice(0, SCALE),
    release.version,
    scaleIngredients,
    JSON.stringify(sampleDraft[0]?.details ?? {}),
    scaleKeys,
  ],
);
const sizesDrafts = await sizes();

const { rows: scaleDrafts } = await db.query<{ barcode: string; key: string }>(
  'select barcode, key from public.brand_rule_drafts where brand_rule_id = $1',
  [scaleId],
);
const activation = await timed(() =>
  call(owner.token, {
    action: 'activate_members',
    brand_rule_id: scaleId,
    request_id: crypto.randomUUID(),
    drafts: draftsKey(scaleDrafts),
    note: 'All of them, timed.',
  }),
);
const scaleRuleIds = (activation.result.body.rule_ids as string[] | undefined) ?? [];
console.log(
  `       5,000 drafts made active through admin-review in ${activation.wallMs} ms ` +
    `(${activation.cpuMs} ms of it the function's CPU)`,
);
check(
  activation.result.status === 200 && scaleRuleIds.length === SCALE && activation.wallMs < 30_000,
  'a brand rule with 5,000 products is made active through admin-review, in one pass',
  { status: activation.result.status, count: scaleRuleIds.length, ...activation, result: null },
);
const sizesActive = await sizes();
const { rows: logRow } = await db.query<{ text_bytes: number; stored_bytes: number }>(
  `select octet_length(details::text) as text_bytes, pg_column_size(details) as stored_bytes
   from public.admin_actions where brand_rule_id = $1 and action = 'write_brand_rule'`,
  [scaleId],
);

// Published, and downloaded as a phone with no release asks for it: with the encodings iOS accepts,
// counting what comes over the wire.

interface Downloaded {
  status: number;
  encoding: string | null;
  wireBytes: number;
  text: string;
}
function download(): Promise<Downloaded> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      `${api}/rest/v1/rpc/knowledge_base_update`,
      {
        method: 'POST',
        headers: { ...headers(shopper.token), 'Accept-Encoding': 'gzip, deflate, br' },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => {
          const wire = Buffer.concat(chunks);
          const encoding = res.headers['content-encoding'] ?? null;
          const body =
            encoding === 'gzip'
              ? gunzipSync(wire)
              : encoding === 'br'
                ? brotliDecompressSync(wire)
                : encoding === 'deflate'
                  ? inflateSync(wire)
                  : wire;
          resolve({
            status: res.statusCode ?? 0,
            encoding,
            wireBytes: wire.length,
            text: body.toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    req.end(JSON.stringify({ have: null, supported_format: RELEASE_FORMAT }));
  });
}

const baseAnswer = await download();
const toPublishScale = await publish(release);
const publishing = await timed(() => call(owner.token, toPublishScale));
const scaleAnswer = await download();
const sizesPublished = await sizes();
const rawBytes = Buffer.byteLength(scaleAnswer.text);
const baseBytes = Buffer.byteLength(baseAnswer.text);
const gzipBytes = gzipSync(scaleAnswer.text).length;
const brotliBytes = brotliCompressSync(scaleAnswer.text, {
  params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5 },
}).length;
const { rows: storedRelease } = await db.query<{ stored: number }>(
  `select pg_column_size(release) as stored from public.knowledge_base_releases
   where format = $1 order by published_at desc limit 1`,
  [RELEASE_FORMAT],
);

// The phone parses the answer and checks the release (readRelease): timed here in Node, as a
// stand-in until the owner times it on the iPhone. Every Edge Function that judges loads it too.
const parseMs: number[] = [];
const checkMs: number[] = [];
let readCount = 0;
for (let i = 0; i < 11; i++) {
  const t0 = performance.now();
  const answer = JSON.parse(scaleAnswer.text) as { release: unknown };
  const t1 = performance.now();
  const read = readRelease(answer.release);
  const t2 = performance.now();
  readCount = read.release?.rules.length ?? -1;
  parseMs.push(t1 - t0);
  checkMs.push(t2 - t1);
}
check(
  publishing.result.status === 200 && scaleAnswer.status === 200 && readCount === baseRules + SCALE,
  'the 5,000 products are published through admin-review, and a phone reads them',
  { status: publishing.result.status, download: scaleAnswer.status, readCount, ...publishing },
);

// Another batch of 100 once the 5,000 are published, when every request to admin-review loads and
// checks a release that big, and the rules for the batch's ingredients include all 5,000.
release = await phone();
const scaleBrand = await cardRow(scaleId);
const extraShown = await judge(
  await deps.loadBrandProducts(scaleCodes.slice(SCALE), true),
  scaleBrand,
);
const extraBatch = await timed(() =>
  call(owner.token, {
    action: 'store_members',
    brand_rule_id: scaleId,
    members: extraShown.ready.map(({ barcode, key }) => ({ barcode, key })),
    confirmed: [...new Set(extraShown.ready.map((r) => r.statement))],
    opened: extraShown.ready.some((j) => j.needsOpened),
  }),
);
check(
  extraShown.ready.length === EXTRA &&
    extraBatch.result.status === 200 &&
    (extraBatch.result.body.products as { outcome: string }[]).every((p) => p.outcome === 'stored'),
  'with 5,000 published, a batch of 100 more is stored',
  { ready: extraShown.ready.length, status: extraBatch.result.status, cpu: extraBatch.cpuMs },
);

// What the review queue reads for a brand rule that size (step 5.6e): 5,000 products of its own, whose
// lists and makers are compared with what they were checked against, and 5,000 of the brand's that
// don't have the ingredient, recorded as looked at.
const LOOKED_AT = 5_000;
const { rows: emptySeen } = await db.query<{ bytes: string }>(
  `select pg_total_relation_size('public.brand_rule_seen') as bytes`,
);
await db.query(
  `with added as (
     insert into public.products (barcode, name, brand_name, brand_owner)
     select '00999201' || lpad(n::text, 6, '0'), 'Scale Dairy butter ' || n, 'SCALE DAIRY',
       'Scale Dairy Inc'
     from generate_series(1, $1) n
     returning id, barcode),
   listed as (
     insert into public.ingredient_snapshots (product_id, source, source_date, raw_text, fingerprint)
     select id, 'usda', '2026-04-01', $2, $3 from added)
   insert into public.brand_rule_seen (brand_rule_id, barcode, fingerprint, judged_with, why)
   select $4, barcode, $3, $5, 'not_at_spot' from added`,
  [LOOKED_AT, BUTTER, labelFingerprint(BUTTER), scaleId, contentHash('this engine')],
);
await db.query('analyze');
await db.query('vacuum full analyze public.brand_rule_seen');
const { rows: fullSeen } = await db.query<{ bytes: string }>(
  `select pg_total_relation_size('public.brand_rule_seen') as bytes`,
);
const newsStart = performance.now();
const scaleNews = await rpc(owner.token, 'admin_brand_rule_news', {
  brand_rule: scaleId,
  judged_with: contentHash('this engine'),
});
const newsMs = Math.round(performance.now() - newsStart);
const scalePage = scaleNews.body as BrandRuleNewsPage;
const seenBytes = Math.round(
  (Number(fullSeen[0]!.bytes) - Number(emptySeen[0]!.bytes)) / LOOKED_AT,
);
check(
  scaleNews.status === 200 &&
    scalePage.members.length === 0 &&
    // The batch above is still drafts.
    scalePage.products.length === EXTRA &&
    newsMs < 4_000,
  'the queue reads a brand rule with 5,000 products and 5,000 looked at in under 4 s',
  { status: scaleNews.status, newsMs, products: scalePage.products?.length },
);
check(seenBytes < 256, 'and each product looked at takes under 256 bytes', seenBytes);
measured.push(
  `admin_brand_rule_news, ${SCALE} members and ${LOOKED_AT} looked at: wall ${newsMs} ms; brand_rule_seen ${seenBytes} B a product`,
);

const retireStart = performance.now();
const scaleRetired = await rpc(owner.token, 'admin_retire_brand_rule', {
  brand_rule: scaleId,
  note: 'Timed.',
});
const retireMs = Math.round(performance.now() - retireStart);
console.log(`       and its 5,000 products retired in ${retireMs} ms`);
const cleared = await call(owner.token, await publish(await phone()));
check(
  scaleRetired.status === 200 && retireMs < 30_000 && cleared.status === 200,
  'and retired in one pass, then published without them',
  { retire: scaleRetired.status, retireMs, publish: cleared.status },
);

const perMember = (from: typeof sizesBefore, to: typeof sizesBefore, tables: string[]) =>
  Math.round(
    tables.reduce((sum, t) => sum + total(to.tables[t]!) - total(from.tables[t]!), 0) / SCALE,
  );
const sorted = (values: number[]) => [...values].sort((a, b) => a - b);

// The limits proposed to the owner (docs/build-plan.md, step 5.6c). CPU is this process's, a stand-in
// for the Edge Function's 2 s, so each request is held to half of that: Supabase's machines can be
// slower than CI's, and Deno isn't Node.
const LIMITS = { raw: 2_500_000, gzip: 400_000, stored: 500_000, member: 1_024, cpuMs: 1_000 };
const memberBytes = perMember(sizesBefore, sizesActive, TABLES);
check(
  rawBytes < LIMITS.raw &&
    gzipBytes < LIMITS.gzip &&
    (storedRelease[0]?.stored ?? Infinity) < LIMITS.stored,
  'a release with 5,000 products is under 2.5 MB, 400 KB compressed and 0.5 MB stored',
  { rawBytes, gzipBytes, stored: storedRelease[0]?.stored },
);
check(
  memberBytes < LIMITS.member,
  'each product takes under 1 KB in the database, its line in the log included',
  memberBytes,
);
const cpuNow = {
  batch: Math.max(...batchTimes.map((t) => t.cpuMs)),
  activation: activation.cpuMs,
  publishing: publishing.cpuMs,
  batchWithRules: extraBatch.cpuMs,
};
check(
  Object.values(cpuNow).every((ms) => ms < LIMITS.cpuMs),
  'admin-review uses under 1 s of CPU for a batch, with no rules published and with 5,000, making 5,000 active, and publishing them',
  cpuNow,
);

measured.push(
  `store_members, 100 products, release with ${baseRules + SCALE} rules: CPU ${extraBatch.cpuMs} ms, wall ${extraBatch.wallMs} ms`,
  `activate_members, ${SCALE} drafts: CPU ${activation.cpuMs} ms, wall ${activation.wallMs} ms`,
  `publish_rules, ${baseRules + SCALE} rules: CPU ${publishing.cpuMs} ms, wall ${publishing.wallMs} ms`,
  `admin_retire_brand_rule, ${SCALE} members: wall ${retireMs} ms`,
  `Release sent to a phone with none: ${baseRules} rules ${baseBytes} B; ${
    baseRules + SCALE
  } rules ${rawBytes} B raw (${Math.round((rawBytes - baseBytes) / SCALE)} B a rule), gzip ${gzipBytes} B, brotli (5) ${brotliBytes} B`,
  `Local API with Accept-Encoding gzip, deflate, br: Content-Encoding ${
    scaleAnswer.encoding ?? 'none'
  }, ${scaleAnswer.wireBytes} B over the wire`,
  `Stored release (pg_column_size): ${storedRelease[0]?.stored} B`,
  `readRelease in Node, ${baseRules + SCALE} rules: JSON.parse first ${Math.round(
    parseMs[0]!,
  )} ms, median ${Math.round(median(parseMs.slice(1)))} ms; check first ${Math.round(
    checkMs[0]!,
  )} ms, median ${Math.round(median(checkMs.slice(1)))} ms (max ${Math.round(
    sorted(checkMs).at(-1)!,
  )} ms)`,
  `Drafts stored (VACUUM FULL): ${growth(sizesBefore, sizesDrafts)}`,
  `Made active: ${growth(sizesBefore, sizesActive)}; database ${kb(
    sizesActive.database - sizesBefore.database,
  )}`,
  `Per member: rules and labels ${perMember(sizesBefore, sizesActive, [
    'rules',
    'rule_labels',
  ])} B, everything ${perMember(sizesBefore, sizesActive, TABLES)} B; log row ${
    logRow[0]?.text_bytes
  } B as text, ${logRow[0]?.stored_bytes} B stored`,
  `Published: ${growth(sizesActive, sizesPublished)}`,
);

// So the fingerprint check that follows finds only its own rules.
await db.query('delete from public.rules where brand_rule_id = any ($1)', [[brandRuleId, scaleId]]);
await db.end();

console.log(
  '\nMeasurements of steps 5.6c and 5.6e (handler CPU is this Node process’s, a stand-in for the Edge Function’s):',
);
for (const line of measured) console.log(`  ${line}`);

if (failures > 0) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log('\nAll brand rule checks passed.');
