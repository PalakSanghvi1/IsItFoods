// Gives every stored ingredient list the current label fingerprint, worked out from its own text
// (build plan step 4.8f), and moves each rule's checked labels to it.
//
// Usage:
//   npm run fingerprints:update -- --dry-run          (read and count, without writing)
//   npm run fingerprints:update                       (write)
//   npm run fingerprints:update -- --max-size-mb 470  (stop before the database grows past this)
//
// It writes to the linked Supabase project with SUPABASE_DB_PASSWORD from .env, or to DATABASE_URL
// (or DB_URL, from `npx supabase status -o env`) when one is set. Running it again is safe: it only
// writes a fingerprint that differs from the one its text gives, so run it again after deploying a
// new read-label function, to catch reads made by the old one.
//
// What it changes, in this order:
// 1. label_reads: the photo candidates' fingerprints. First, so a candidate published while this
//    runs carries the new fingerprint into its list.
// 2. ingredient_snapshots and off_products: each list's fingerprint. Nothing else: not the text,
//    the dates (created_at, source_date, imported_at, last_modified) or the parsed list, so which
//    list is a product's newest doesn't change. A row whose text or fingerprint changed while this
//    ran is left for the next run.
// 3. rule_labels: they store no text, so each one on an older version is matched to the list it
//    was checked against, which is known only when none of the product's stored lists has changed
//    since the check (no created_at or imported_at later than checked_at) and those whose version 1
//    fingerprint is the one stored all read the same. Then the label gets their new fingerprint.
//    Otherwise it's left as it is, which never matches, so the rule doesn't count for that product
//    until someone checks it again, and it's listed here. Claims record the fingerprint of the list
//    they were about (submissions.label_fingerprint, from step 5.2), and get the same treatment,
//    keeping their updated_at.
// A dry run reads in a read-only session.
//
// Every changed row is a new row version, and the database has little room to spare, so it
// writes in small batches, vacuums the table every 10,000 changed rows so the space is reused, and
// checks the database's size before each batch and after each vacuum: above --max-size-mb (480 by
// default) it stops, says what's left, and running it again carries on. One batch can still take
// it a little past the limit.
//
// --page-size sets how many rows it reads at a time (5,000); CI uses a small one, to read several.
import { createHash } from 'node:crypto';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { LABEL_FINGERPRINT_VERSION, labelFingerprint } from '@isitfoods/engine';
import type pg from 'pg';
import { databaseClient } from './database';
import { labelFingerprintV1 } from './fingerprint-v1';

/** Rows written in one statement. */
const WRITE = 1_000;
/** Changed rows between vacuums. */
const VACUUM_EVERY = 10_000;
/** Fingerprints of the current version start with this. */
const CURRENT = `${LABEL_FINGERPRINT_VERSION}:`;

const { values } = parseArgs({
  options: {
    'dry-run': { type: 'boolean' },
    'max-size-mb': { type: 'string', default: '480' },
    'page-size': { type: 'string', default: '5000' },
  },
});
const dryRun = values['dry-run'] ?? false;
const maxBytes = Number(values['max-size-mb']) * 1024 * 1024;
if (!(maxBytes > 0)) throw new Error('Give --max-size-mb as a number of megabytes.');
/** Rows read at a time. */
const PAGE = Number(values['page-size']);
if (!Number.isInteger(PAGE) || PAGE < 1) throw new Error('Give --page-size as a whole number.');

/** A table of ingredient lists, each with its text and fingerprint. */
interface ListTable {
  table: 'label_reads' | 'ingredient_snapshots' | 'off_products';
  key: string;
  keyType: 'uuid' | 'text';
  text: string;
  /** Which rows have a fingerprint to keep current. */
  where: string;
}

const LIST_TABLES: ListTable[] = [
  {
    table: 'label_reads',
    key: 'id',
    keyType: 'uuid',
    text: 'raw_text',
    where: 'fingerprint is not null',
  },
  { table: 'ingredient_snapshots', key: 'id', keyType: 'uuid', text: 'raw_text', where: 'true' },
  {
    table: 'off_products',
    key: 'barcode',
    keyType: 'text',
    text: 'ingredients_text',
    where: 'true',
  },
];

interface Counts {
  read: number;
  current: number;
  updated: number;
  /** Changed while this ran, so left for the next run. */
  skipped: number;
  /** A fingerprint with no text to work it out from. */
  noText: number;
}

class SizeStop extends Error {}

const client = databaseClient();
await client.connect();
try {
  if (dryRun) await client.query('set default_transaction_read_only = on');
  const hasClaims =
    (
      await client.query(
        `select 1 from information_schema.columns
         where table_schema = 'public' and table_name = 'submissions' and column_name = 'label_fingerprint'`,
      )
    ).rowCount !== 0;
  await preflight();
  const results = new Map<string, Counts>();
  let stopped: SizeStop | null = null;
  for (const table of LIST_TABLES) {
    const counts: Counts = { read: 0, current: 0, updated: 0, skipped: 0, noText: 0 };
    results.set(table.table, counts);
    try {
      await refingerprint(table, counts);
    } catch (e) {
      if (!(e instanceof SizeStop)) throw e;
      stopped = e;
    }
    report(table.table, counts);
    if (stopped) break;
  }
  if (!stopped) {
    try {
      await checkedLabels(hasClaims);
    } catch (e) {
      if (!(e instanceof SizeStop)) throw e;
      stopped = e;
    }
  }
  await leftOver(hasClaims);
  if (stopped) {
    console.error(stopped.message);
    process.exitCode = 1;
  }
} finally {
  await client.end();
}

// --- Lists ---

/** Gives every row of one table the fingerprint of its own text. */
async function refingerprint(t: ListTable, counts: Counts): Promise<void> {
  let after: string | null = null;
  let sinceVacuum = 0;
  for (;;) {
    const page: pg.QueryResult<{ key: string; text: string | null; fingerprint: string | null }> =
      await client.query(
        `select ${t.key}::text as key, ${t.text} as text, fingerprint
         from public.${t.table}
         where ${t.where} and ($1::${t.keyType} is null or ${t.key} > $1::${t.keyType})
         order by ${t.key}
         limit $2`,
        [after, PAGE],
      );
    if (page.rows.length === 0) break;
    after = page.rows.at(-1)!.key;
    counts.read += page.rows.length;

    const changes: { key: string; old: string | null; md5: string; fingerprint: string }[] = [];
    for (const row of page.rows) {
      if (row.text === null) {
        counts.noText++;
        continue;
      }
      const fingerprint = labelFingerprint(row.text);
      if (row.fingerprint === fingerprint) counts.current++;
      else changes.push({ key: row.key, old: row.fingerprint, md5: md5(row.text), fingerprint });
    }
    if (counts.read % 50_000 < PAGE) {
      console.log(`${t.table}: read ${counts.read.toLocaleString()}...`);
    }
    if (dryRun) {
      counts.updated += changes.length;
      continue;
    }

    for (let i = 0; i < changes.length; i += WRITE) {
      await checkSize(`before writing ${t.table}`);
      const batch = changes.slice(i, i + WRITE);
      // Only where the row still has the text and fingerprint read above.
      const result = await client.query(
        `update public.${t.table} t set fingerprint = c.fingerprint
         from unnest($1::${t.keyType}[], $2::text[], $3::text[], $4::text[])
           as c (key, old, md5, fingerprint)
         where t.${t.key} = c.key and t.fingerprint is not distinct from c.old
           and md5(t.${t.text}) = c.md5`,
        [
          batch.map((c) => c.key),
          batch.map((c) => c.old),
          batch.map((c) => c.md5),
          batch.map((c) => c.fingerprint),
        ],
      );
      const updated = result.rowCount ?? 0;
      counts.updated += updated;
      counts.skipped += batch.length - updated;
      sinceVacuum += updated;
      if (sinceVacuum >= VACUUM_EVERY) {
        await client.query(`vacuum public.${t.table}`);
        sinceVacuum = 0;
        await checkSize(`after vacuuming ${t.table}`);
      }
    }
  }
  if (sinceVacuum > 0) {
    await client.query(`vacuum public.${t.table}`);
    await checkSize(`after vacuuming ${t.table}`);
  }
}

function report(table: string, c: Counts): void {
  console.log(
    `${table}: ${c.read.toLocaleString()} read, ${c.current.toLocaleString()} already current, ` +
      `${c.updated.toLocaleString()} ${dryRun ? 'to update' : 'updated'}` +
      (c.skipped ? `, ${c.skipped.toLocaleString()} changed while this ran (run it again)` : '') +
      (c.noText
        ? `, ${c.noText.toLocaleString()} with a fingerprint but no text (left as is)`
        : '') +
      '.',
  );
}

// --- Rules, and claims about a product's list ---

/** A fingerprint recorded for a list that was looked at, with no copy of the text. */
interface Recorded {
  /** The rule or claim. */
  id: string;
  status: string;
  barcode: string;
  fingerprint: string;
  /** When the list was looked at, as text, so it keeps its microseconds. */
  at: string;
  /** Where the list came from and its date, as lookup_product gave them, when they were recorded. */
  source?: string | null;
  date?: string | null;
}

/**
 * Moves the fingerprints rules were checked against (rule_labels), and those claims recorded for
 * the list they were about (submissions.label_fingerprint, where the database has it, from step
 * 5.2), to the current version, from the list each was recorded for.
 */
async function checkedLabels(hasClaims: boolean): Promise<void> {
  const rules = await client.query<Recorded>(
    `select rl.rule_id as id, r.status, rl.barcode, rl.fingerprint, rl.checked_at::text as at
     from public.rule_labels rl join public.rules r on r.id = rl.rule_id
     order by r.status, rl.rule_id, rl.barcode`,
  );
  await moveRecorded('rule_labels', 'rule', rules.rows, (r, fingerprint) =>
    client.query(
      `update public.rule_labels set fingerprint = $4
       where rule_id = $1 and barcode = $2 and fingerprint = $3`,
      [r.id, r.barcode, r.fingerprint, fingerprint],
    ),
  );

  if (!hasClaims) return;
  const claims = await client.query<Recorded>(
    `select id, status, barcode, label_fingerprint as fingerprint, created_at::text as at,
       label_source as source, label_date::text as date
     from public.submissions
     where label_fingerprint is not null and barcode is not null
     order by created_at`,
  );
  // Without touching updated_at, which a trigger sets on every change.
  await moveRecorded('submissions', 'claim', claims.rows, async (c, fingerprint) => {
    await client.query('begin');
    try {
      await client.query(
        'alter table public.submissions disable trigger submissions_set_updated_at',
      );
      await client.query(
        'update public.submissions set label_fingerprint = $3 where id = $1 and label_fingerprint = $2',
        [c.id, c.fingerprint, fingerprint],
      );
      await client.query(
        'alter table public.submissions enable trigger submissions_set_updated_at',
      );
      await client.query('commit');
    } catch (e) {
      await client.query('rollback');
      throw e;
    }
  });
}

/**
 * Gives each recorded fingerprint still on version 1 the current one, when the list it was
 * recorded for is known: none of the product's stored lists has changed since, and those with that
 * version 1 fingerprint (for a claim, also from the source and date it recorded) all read the same. A list that changed since may have been the one looked
 * at, and another with the same version 1 fingerprint may read differently, so then it can't be
 * known: it's left, and listed.
 */
async function moveRecorded(
  table: string,
  what: string,
  rows: Recorded[],
  update: (r: Recorded, fingerprint: string) => Promise<unknown>,
): Promise<void> {
  let current = 0;
  let moved = 0;
  const unknown: string[] = [];
  for (const r of rows) {
    if (r.fingerprint.startsWith(CURRENT)) {
      current++;
      continue;
    }
    // A list is dated when it's stored or rewritten (created_at, imported_at), compared in the
    // database so microseconds count.
    // Source and date as current_ingredient_list gives them, which is what a claim recorded.
    const lists = await client.query<{
      text: string;
      unchanged: boolean;
      source: string;
      date: string | null;
    }>(
      `select s.raw_text as text, s.created_at <= $2::timestamptz as unchanged, s.source,
         s.source_date::text as date
       from public.ingredient_snapshots s join public.products p on p.id = s.product_id
       where p.barcode = $1
       union all
       select o.ingredients_text, o.imported_at <= $2::timestamptz, 'open_food_facts',
         o.last_modified::date::text
       from public.off_products o where o.barcode = $1`,
      [r.barcode, r.at],
    );
    // A claim also recorded where its list came from and its date, so only a list with those can
    // be the one it was about: another with the same version 1 fingerprint may read differently.
    const matching = lists.rows.filter(
      (l) =>
        labelFingerprintV1(l.text) === r.fingerprint &&
        (r.source == null || l.source === r.source) &&
        (r.date == null || l.date === r.date),
    );
    const changedSince = lists.rows.some((l) => !l.unchanged);
    const fingerprints = [...new Set(matching.map((l) => labelFingerprint(l.text)))];
    if (!changedSince && fingerprints.length === 1) {
      if (!dryRun) {
        await checkSize(`before writing ${table}`);
        await update(r, fingerprints[0]!);
      }
      moved++;
      continue;
    }
    const why =
      matching.length === 0
        ? 'no stored list for the product has its fingerprint'
        : changedSince
          ? "the product's lists have changed since"
          : 'more than one list fits, and they read differently';
    unknown.push(`  ${r.status} ${what} ${r.id}, product ${r.barcode}: ${why}`);
  }
  const action = what === 'rule' ? 'to check again' : 'whose list is unknown';
  console.log(
    `${table}: ${rows.length} read, ${current} already current, ${moved} ${dryRun ? 'to update' : 'updated'}, ` +
      `${unknown.length} ${action}${unknown.length ? ':' : '.'}`,
  );
  for (const line of unknown) console.log(line);
}

// --- Safety ---

/** Says how big the database is, and what could keep a vacuum from freeing space. */
async function preflight(): Promise<void> {
  const size = await databaseSize();
  console.log(
    `Database: ${mb(size)} MB, stopping above ${mb(maxBytes)} MB.${dryRun ? ' Dry run: nothing is written.' : ''}`,
  );
  const old = await client.query<{ pid: number; state: string; age: string }>(
    `select pid, state, (now() - xact_start)::text as age
     from pg_stat_activity
     where backend_xmin is not null and pid <> pg_backend_pid() and xact_start < now() - interval '5 minutes'
     order by xact_start limit 3`,
  );
  for (const t of old.rows) {
    console.log(
      `Note: connection ${t.pid} (${t.state}) has had a transaction open for ${t.age}; until it ends, vacuum can't reuse the space this frees.`,
    );
  }
  if (!dryRun && size > maxBytes) {
    throw new Error(`The database is already over ${mb(maxBytes)} MB. Nothing was written.`);
  }
}

async function checkSize(when: string): Promise<void> {
  const size = await databaseSize();
  if (size > maxBytes) {
    throw new SizeStop(
      `Stopped ${when}: the database is ${mb(size)} MB, over ${mb(maxBytes)} MB. ` +
        'What was written is kept; vacuum or make room, then run it again to carry on.',
    );
  }
}

async function databaseSize(): Promise<number> {
  const { rows } = await client.query<{ size: string }>(
    'select pg_database_size(current_database())::text as size',
  );
  return Number(rows[0]!.size);
}

/** How many fingerprints are still on an older version, in each table. */
async function leftOver(hasClaims: boolean): Promise<void> {
  const { rows } = await client.query<{ name: string; count: string }>(
    `select 'label_reads' as name, count(*)::text as count from public.label_reads
       where fingerprint is not null and fingerprint not like $1
     union all select 'ingredient_snapshots', count(*)::text from public.ingredient_snapshots
       where fingerprint not like $1
     union all select 'off_products', count(*)::text from public.off_products
       where fingerprint not like $1
     union all select 'rule_labels', count(*)::text from public.rule_labels
       where fingerprint not like $1` +
      (hasClaims
        ? ` union all select 'submissions', count(*)::text from public.submissions
             where label_fingerprint is not null and label_fingerprint not like $1`
        : ''),
    [`${CURRENT}%`],
  );
  console.log(
    `On an older version now: ${rows.map((r) => `${r.name} ${Number(r.count).toLocaleString()}`).join(', ')}.`,
  );
}

function md5(text: string): string {
  return createHash('md5').update(text, 'utf8').digest('hex');
}

function mb(bytes: number): string {
  return (bytes / 1024 / 1024).toFixed(0);
}
