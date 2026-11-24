// Checks moving stored fingerprints to the current version (build plan step 4.8f) against a local
// Supabase: it puts the stored lists' fingerprints back to version 1, adds a photo candidate, four
// rules and two claims, runs `npm run fingerprints:update` as a dry run and then for real, and
// checks that every list has the fingerprint of its own text with its dates untouched, that each
// rule's and claim's label moved only when the list it was recorded for is known, and that the USDA
// and Open Food Facts imports give a list a new fingerprint without redating it. CI runs it last,
// after the imports and the knowledge base check (which loads the ingredients the rules point to).
//
// Usage:
//   npx supabase status -o env > supabase.env
//   npx tsx --env-file=supabase.env scripts/check-fingerprints.ts
//
// It rewrites fingerprints and lists with the local database connection, so never point it at the
// hosted project.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { labelFingerprint, normalizeBarcode } from '@isitfoods/engine';
import { databaseClient } from './database';
import { labelFingerprintV1 } from './fingerprint-v1';

const dbUrl = process.env.DB_URL ?? process.env.DATABASE_URL;
if (!dbUrl || !/^postgres(ql)?:\/\/([^@/]*@)?(127\.0\.0\.1|localhost)[:/]/.test(dbUrl)) {
  console.error(
    'This check only runs against a local Supabase: run it with `npx supabase status -o env`.',
  );
  process.exit(1);
}

let failures = 0;
function check(ok: boolean, what: string, detail: unknown) {
  console.log(`${ok ? 'ok    ' : 'FAILED'} ${what}`);
  if (!ok) {
    console.log(`       got: ${JSON.stringify(detail)?.slice(0, 1500)}`);
    failures++;
  }
}

function run(script: string, ...args: string[]): string {
  const result = spawnSync('npx', ['tsx', script, ...args], {
    env: process.env,
    encoding: 'utf8',
    shell: true,
  });
  if (result.status !== 0) {
    console.error(result.stdout, result.stderr);
    process.exit(1);
  }
  return result.stdout;
}

/** Rows as JSON with their fingerprints left out, to compare everything else. */
function withoutFingerprints(rows: { fingerprint: string }[]): string {
  return JSON.stringify(rows.map((r) => ({ ...r, fingerprint: null })));
}

interface Snapshot {
  id: string;
  barcode: string;
  source: string;
  /** How many lists the product has. */
  lists: number;
  raw_text: string;
  fingerprint: string;
  source_date: string;
  created_at: string;
  parsed: unknown;
}
interface OffRow {
  barcode: string;
  ingredients_text: string;
  fingerprint: string;
  imported_at: string;
  last_modified: string;
}

const db = databaseClient();
await db.connect();

const snapshotsNow = async () =>
  (
    await db.query<Snapshot>(
      `select s.id, p.barcode, s.source,
         (select count(*) from public.ingredient_snapshots o where o.product_id = s.product_id)::int
           as lists,
         s.raw_text, s.fingerprint, s.source_date::text, s.created_at::text, s.parsed
       from public.ingredient_snapshots s join public.products p on p.id = s.product_id
       order by p.barcode, s.id`,
    )
  ).rows;
const offNow = async () =>
  (
    await db.query<OffRow>(
      `select barcode, ingredients_text, fingerprint, imported_at::text, last_modified::text
       from public.off_products order by barcode`,
    )
  ).rows;

// --- The state before step 4.8f: every fingerprint on version 1 ---

let snapshots = await snapshotsNow();
let offRows = await offNow();
// Products from the USDA sample with only a USDA list, so the USDA import is all that writes them
// (other checks store products of their own).
const sample = new Set(
  (
    JSON.parse(readFileSync('data/usda-sample.json', 'utf8')) as { foods: { gtinUpc?: string }[] }
  ).foods
    .map((f) => normalizeBarcode(f.gtinUpc ?? ''))
    .filter((b) => b !== undefined),
);
const usdaOnly = snapshots.filter(
  (s) => s.source === 'usda' && s.lists === 1 && sample.has(s.barcode),
);
if (usdaOnly.length < 4 || offRows.length < 1) {
  console.error('Import the USDA and Open Food Facts samples first.');
  process.exit(1);
}
await db.query(
  `update public.ingredient_snapshots s set fingerprint = v.fingerprint
   from unnest($1::uuid[], $2::text[]) as v (id, fingerprint) where s.id = v.id`,
  [snapshots.map((s) => s.id), snapshots.map((s) => labelFingerprintV1(s.raw_text))],
);
await db.query(
  `update public.off_products o set fingerprint = v.fingerprint
   from unnest($1::text[], $2::text[]) as v (barcode, fingerprint) where o.barcode = v.barcode`,
  [offRows.map((o) => o.barcode), offRows.map((o) => labelFingerprintV1(o.ingredients_text))],
);
const [a, b, c, d] = usdaOnly as [Snapshot, Snapshot, Snapshot, Snapshot];
// A parsed list, to show it's kept.
await db.query(`update public.ingredient_snapshots set parsed = '{"kept": true}' where id = $1`, [
  a.id,
]);
// An older photo of product D's list with a period added: the same version 1 fingerprint, but it
// reads differently.
const photoText = `${d.raw_text}.`;
await db.query(
  `insert into public.ingredient_snapshots
     (id, product_id, source, source_date, raw_text, fingerprint, photo_path, created_at)
   select '40000000-0000-0000-0000-000000000201', product_id, 'label_photo', source_date, $2, $3,
     'x/d.jpg', now() - interval '2 days'
   from public.ingredient_snapshots where id = $1`,
  [d.id, photoText, labelFingerprintV1(photoText)],
);

const candidateText = 'Wheat flour, salt. *Gelatin';
await db.query(
  `insert into public.label_reads
     (id, barcode, outcome, prompt_version, attempts, cost_usd, raw_text, fingerprint, photo_path, photo_sha256)
   values
     ('40000000-0000-0000-0000-000000000001', $1, 'read', '2', '[]', 0, $2, $3, 'x/a.jpg', repeat('c', 64)),
     ('40000000-0000-0000-0000-000000000002', $1, 'read', '2', '[]', 0, null, 'abcdef0123456789', null, null)`,
  [a.barcode, candidateText, labelFingerprintV1(candidateText)],
);

// Rule 1 was checked against product A's list as it is; rule 2's list isn't stored; product C's
// list changed after rule 3 was checked; rule 4 was checked a day ago, between D's photo and its
// USDA list, so either could be the list it was checked against.
const RULES = ['1', '2', '3', '4'].map((n) => `40000000-0000-0000-0000-00000000010${n}`);
const [rule1, rule2, rule3, rule4] = RULES as [string, string, string, string];
await db.query(
  `insert into public.rules
     (id, scope, scope_id, ingredient_id, comes_from, evidence_kind, evidence_date, status, verified_at)
   select id, 'product', barcode, 'enzymes', '{plant}', 'manufacturer_statement', '2026-10-01',
     'active', now()
   from unnest($1::uuid[], $2::text[]) as r (id, barcode)`,
  [RULES, [a.barcode, b.barcode, c.barcode, d.barcode]],
);
await db.query(
  `insert into public.rule_labels (rule_id, barcode, fingerprint, checked_at) values
     ($1, $2, $3, now()),
     ($4, $5, 'deadbeefdeadbeef', now()),
     ($6, $7, $8, $9::timestamptz - interval '1 day'),
     ($10, $11, $12, now() - interval '1 day')`,
  [
    rule1,
    a.barcode,
    labelFingerprintV1(a.raw_text),
    rule2,
    b.barcode,
    rule3,
    c.barcode,
    labelFingerprintV1(c.raw_text),
    c.created_at,
    rule4,
    d.barcode,
    labelFingerprintV1(d.raw_text),
  ],
);

// Claims recorded with the list they were about (step 5.2), as store_submission records them:
// claim 1 about product A's USDA list as it is; claim 2 about product C's list before it changed;
// claim 3 about product D's USDA list, which only its recorded source tells apart from D's older
// photo (same version 1 fingerprint, read differently). Their updated_at, which a trigger sets on
// every change, must stay as it is, and so must the claims the other checks stored.
const SHOPPER = '40000000-0000-0000-0000-000000000301';
const CLAIMS = ['1', '2', '3'].map((n) => `40000000-0000-0000-0000-00000000040${n}`);
const claim2 = CLAIMS[1]!;
await db.query(
  `insert into auth.users (id, aud, role) values ($1, 'authenticated', 'authenticated')`,
  [SHOPPER],
);
await db.query(
  `insert into public.submissions
     (id, submitted_by, claim, barcode, label_fingerprint, label_source, label_date, created_at,
      updated_at)
   select id, $1, 'The enzymes are microbial.', barcode, fingerprint, source, date::date,
     coalesce(at::timestamptz, now()) - before::interval, now() - interval '1 hour'
   from unnest($2::uuid[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[])
     as c (id, barcode, fingerprint, source, date, at, before)`,
  [
    SHOPPER,
    CLAIMS,
    [a.barcode, c.barcode, d.barcode],
    [a.raw_text, c.raw_text, d.raw_text].map(labelFingerprintV1),
    ['usda', null, 'usda'],
    [a.source_date, null, d.source_date],
    // Claims 1 and 3 now, claim 2 a day before product C's list.
    [null, c.created_at, null],
    ['0', '1 day', '0'],
  ],
);
const claimsNow = async () =>
  (
    await db.query<{ id: string; label_fingerprint: string; updated_at: string }>(
      `select id, label_fingerprint, updated_at::text from public.submissions
       where id = any($1::uuid[]) order by id`,
      [CLAIMS],
    )
  ).rows;
const otherClaimsNow = async () =>
  (
    await db.query<{ id: string; label_fingerprint: string | null; updated_at: string }>(
      `select id, label_fingerprint, updated_at::text from public.submissions
       where id <> all($1::uuid[]) order by id`,
      [CLAIMS],
    )
  ).rows;
const claimsBefore = await claimsNow();
const otherClaimsBefore = await otherClaimsNow();

const readsNow = async () =>
  (
    await db.query<{ id: string; fingerprint: string | null }>(
      'select id, fingerprint from public.label_reads order by id',
    )
  ).rows;
const labelsNow = async () =>
  (
    await db.query<{ rule_id: string; fingerprint: string; checked_at: string }>(
      `select rule_id, fingerprint, checked_at::text from public.rule_labels
       where rule_id = any($1::uuid[]) order by rule_id`,
      [RULES],
    )
  ).rows;
const labelsBefore = await labelsNow();
const readsBefore = await readsNow();
snapshots = await snapshotsNow();
offRows = await offNow();

// --- A dry run writes nothing ---

const dry = run('scripts/refingerprint.ts', '--dry-run');
check(
  dry.includes(
    `ingredient_snapshots: ${snapshots.length.toLocaleString()} read, 0 already current, ${snapshots.length.toLocaleString()} to update.`,
  ) &&
    dry.includes(
      `off_products: ${offRows.length} read, 0 already current, ${offRows.length} to update.`,
    ),
  'a dry run counts every list to update',
  dry,
);
check(
  JSON.stringify(await snapshotsNow()) === JSON.stringify(snapshots) &&
    JSON.stringify(await offNow()) === JSON.stringify(offRows) &&
    JSON.stringify(await labelsNow()) === JSON.stringify(labelsBefore) &&
    JSON.stringify(await readsNow()) === JSON.stringify(readsBefore) &&
    JSON.stringify(await claimsNow()) === JSON.stringify(claimsBefore),
  'and writes nothing',
  dry,
);

// --- The real run, reading 1,000 rows at a time so it takes several pages ---

const real = run('scripts/refingerprint.ts', '--page-size', '1000');
const after = await snapshotsNow();
check(
  after.every((s) => s.fingerprint === labelFingerprint(s.raw_text)) &&
    after.every((s) => s.fingerprint.startsWith('v2:')),
  'every USDA list gets the current fingerprint of its own text',
  real,
);
check(
  withoutFingerprints(after) === withoutFingerprints(snapshots),
  'with its text, dates and parsed list untouched',
  after.find((s, i) => s.created_at !== snapshots[i]!.created_at),
);
const offAfter = await offNow();
check(
  offAfter.every((o) => o.fingerprint === labelFingerprint(o.ingredients_text)) &&
    withoutFingerprints(offAfter) === withoutFingerprints(offRows),
  'and so does every Open Food Facts list, keeping imported_at and last_modified',
  offAfter,
);
const reads = (
  await db.query<{ id: string; fingerprint: string }>(
    `select id, fingerprint from public.label_reads
     where id in ('40000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000002')
     order by id`,
  )
).rows;
check(
  reads[0]?.fingerprint === labelFingerprint(candidateText) &&
    reads[1]?.fingerprint === 'abcdef0123456789' &&
    real.includes('1 with a fingerprint but no text (left as is)'),
  'a photo candidate gets it too, and one without text is left and reported',
  { reads, real },
);
const labels = await labelsNow();
check(
  labels[0]?.fingerprint === labelFingerprint(a.raw_text) &&
    labels[0]?.checked_at === labelsBefore[0]?.checked_at,
  "a rule checked against a stored list that hasn't changed since moves to that list's fingerprint",
  labels,
);
check(
  labels[1]?.fingerprint === 'deadbeefdeadbeef' &&
    labels[2]?.fingerprint === labelFingerprintV1(c.raw_text) &&
    real.includes(`active rule ${rule2}, product ${b.barcode}: no stored list`) &&
    real.includes(
      `active rule ${rule3}, product ${c.barcode}: the product's lists have changed since`,
    ),
  "one whose list isn't stored, or changed since, is left and listed to check again",
  { labels, real },
);
check(
  labels[3]?.fingerprint === labelFingerprintV1(d.raw_text) &&
    real.includes(
      `active rule ${rule4}, product ${d.barcode}: the product's lists have changed since`,
    ),
  'and so is one whose list may have been rewritten since, though an older photo still fits',
  { labels, real },
);
const claims = await claimsNow();
check(
  claims[0]?.label_fingerprint === labelFingerprint(a.raw_text) &&
    claims[1]?.label_fingerprint === labelFingerprintV1(c.raw_text) &&
    claims.every((cl, i) => cl.updated_at === claimsBefore[i]?.updated_at) &&
    real.includes(
      `pending claim ${claim2}, product ${c.barcode}: the product's lists have changed since`,
    ),
  "claims move the same way, keeping updated_at, and one whose list isn't known is listed",
  { claims, real },
);
check(
  claims[2]?.label_fingerprint === labelFingerprint(d.raw_text),
  'a claim moves to the list from the source and date it recorded, when another reads differently',
  { claims, real },
);
check(
  JSON.stringify(await otherClaimsNow()) === JSON.stringify(otherClaimsBefore),
  'claims already on the current version are left as they are',
  await otherClaimsNow(),
);
const allReads = (
  await db.query<{ raw_text: string; fingerprint: string }>(
    'select raw_text, fingerprint from public.label_reads where raw_text is not null and fingerprint is not null',
  )
).rows;
check(
  allReads.every((r) => r.fingerprint === labelFingerprint(r.raw_text)),
  'every label read with text has the fingerprint of its text',
  allReads.filter((r) => r.fingerprint !== labelFingerprint(r.raw_text)),
);
await db.query(`update public.submissions set claim = 'The enzymes are animal.' where id = $1`, [
  claim2,
]);
const touched = (await claimsNow())[1];
check(
  touched !== undefined && touched.updated_at !== claimsBefore[1]?.updated_at,
  'and the trigger that sets updated_at works again afterwards',
  touched,
);

const again = run('scripts/refingerprint.ts');
check(
  again.includes(
    `ingredient_snapshots: ${snapshots.length.toLocaleString()} read, ${snapshots.length.toLocaleString()} already current, 0 updated.`,
  ) &&
    again.includes(
      `off_products: ${offRows.length} read, ${offRows.length} already current, 0 updated.`,
    ),
  'running it again changes nothing',
  again,
);

// --- The imports never redate a list for its fingerprint ---

// Both imports once as they are, so what the other checks stored doesn't count below.
run('scripts/usda-import.ts', 'data/usda-sample.json');
run('scripts/off-import.ts', 'data/off-sample.tsv');

// Product A's list back on version 1; B's with different spacing; C's changed.
await db.query('update public.ingredient_snapshots set fingerprint = $2 where id = $1', [
  a.id,
  labelFingerprintV1(a.raw_text),
]);
const spaced = `\n${b.raw_text.replace(/ /g, '  ')} `;
await db.query(
  'update public.ingredient_snapshots set raw_text = $2, fingerprint = $3 where id = $1',
  [b.id, spaced, labelFingerprint(spaced)],
);
await db.query(
  'update public.ingredient_snapshots set raw_text = $2, fingerprint = $3 where id = $1',
  [c.id, 'Changed list', labelFingerprint('Changed list')],
);
const usda = run('scripts/usda-import.ts', 'data/usda-sample.json');
const imported = new Map((await snapshotsNow()).map((s) => [s.id, s]));
check(
  usda.includes('Ingredient lists: 1 added or changed, 1 given only a new fingerprint') &&
    imported.get(a.id)?.fingerprint === labelFingerprint(a.raw_text) &&
    imported.get(a.id)?.created_at === a.created_at,
  'the USDA import gives a list on version 1 the current fingerprint and keeps its date',
  usda,
);
check(
  imported.get(b.id)?.raw_text === spaced && imported.get(b.id)?.created_at === b.created_at,
  "a list that differs only in spacing isn't a change",
  imported.get(b.id),
);
check(
  imported.get(c.id)?.raw_text === c.raw_text && imported.get(c.id)?.created_at !== c.created_at,
  'and a changed list is updated and dated now',
  imported.get(c.id),
);

const off = (await offNow())[0]!;
await db.query('update public.off_products set fingerprint = $2 where barcode = $1', [
  off.barcode,
  labelFingerprintV1(off.ingredients_text),
]);
const offImport = run('scripts/off-import.ts', 'data/off-sample.tsv');
const offImported = (await offNow()).find((o) => o.barcode === off.barcode);
check(
  offImport.includes('Written: 0 added or changed, 0 removed, 1 given only a new fingerprint') &&
    offImported?.fingerprint === labelFingerprint(off.ingredients_text) &&
    offImported?.imported_at === off.imported_at,
  'the Open Food Facts import does the same, keeping imported_at',
  offImport,
);

// --- Tidy up ---

await db.query('delete from public.rules where id = any($1::uuid[])', [RULES]);
await db.query('delete from public.submissions where id = any($1::uuid[])', [CLAIMS]);
await db.query('delete from auth.users where id = $1', [SHOPPER]);
await db.query(`delete from public.label_reads where id::text like '40000000-%'`);
await db.query(
  `delete from public.ingredient_snapshots where id = '40000000-0000-0000-0000-000000000201'`,
);
await db.query(
  'update public.ingredient_snapshots set raw_text = $2, fingerprint = $3 where id = $1',
  [b.id, b.raw_text, labelFingerprint(b.raw_text)],
);
await db.query(`update public.ingredient_snapshots set parsed = null where id = $1`, [a.id]);
await db.end();

if (failures > 0) {
  console.error(`${failures} check(s) failed.`);
  process.exit(1);
}
console.log('All fingerprint checks passed.');
