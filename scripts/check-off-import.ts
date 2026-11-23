// Checks, against a local Supabase, that `scripts/off-import.ts` leaves out only the products that
// have a USDA list, after `scripts/usda-import.ts` and `scripts/off-import.ts` have loaded
// data/usda-sample.json and data/off-sample.tsv. It changes two products, imports the Open Food
// Facts sample again and checks:
//
// - A product first stored from a label photo, which has only its barcode in products, keeps its
//   Open Food Facts row, so the barcode lookup still shows Open Food Facts' name for it.
// - A product whose USDA list was removed (as usda-import.ts removes a list it can't separate from
//   package text) gets its Open Food Facts row, so the lookup falls back to that list.
//
// Then it puts both products back and imports the sample once more, which removes the second
// product's row again, as for any product USDA lists. It leaves both products as the samples load
// them even when something fails, for the checks that run after it. CI runs it.
//
// Usage:
//   npx supabase status -o env > supabase.env
//   npx tsx --env-file=supabase.env scripts/check-off-import.ts
//
// It writes to the local database, so never point it at the hosted project.
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { labelFingerprint, normalizeBarcode } from '@isitfoods/engine';
import { databaseClient } from './database';

// The URL databaseClient() and the import connect to, in the same order.
const dbUrl = process.env.DATABASE_URL ?? process.env.DB_URL;
if (!dbUrl) {
  console.error('Run with the variables from `npx supabase status -o env`.');
  process.exit(1);
}
if (!/^postgres(ql)?:\/\/([^@/]*@)?(127\.0\.0\.1|localhost)[:/]/.test(dbUrl)) {
  console.error('This check only runs against a local Supabase.');
  process.exit(1);
}

/** Lithuanian Rye Bread, which only Open Food Facts has in the samples. */
const PHOTOGRAPHED = normalizeBarcode('0000127534587')!;
/** A product in both samples, with a USDA list. */
const UNLISTED = normalizeBarcode('0000236598784')!;
const LABEL = 'Rye flour, water, salt.';

let failures = 0;
function check(ok: boolean, what: string, detail: unknown) {
  console.log(`${ok ? 'ok    ' : 'FAILED'} ${what}`);
  if (!ok) {
    console.log(`       got: ${JSON.stringify(detail)?.slice(0, 1500)}`);
    failures++;
  }
}

/** Imports the Open Food Facts sample, and returns its "Written: ..." line. */
function importSample(): string {
  const run = spawnSync('npx tsx scripts/off-import.ts data/off-sample.tsv', {
    env: process.env,
    encoding: 'utf8',
    shell: true,
  });
  if (run.status !== 0) throw new Error(['The import failed:', run.stdout, run.stderr].join('\n'));
  return /^Written: .*$/m.exec(run.stdout)?.[0] ?? run.stdout;
}

interface Lookup {
  product: { name: string | null } | null;
  ingredients: { source: string } | null;
  attribution: { text: string } | null;
}

/** Runs the database with one connection at a time, closing it before an import. */
async function withDatabase<T>(work: (db: ReturnType<typeof databaseClient>) => Promise<T>) {
  const db = databaseClient();
  await db.connect();
  try {
    return await work(db);
  } finally {
    await db.end();
  }
}

async function offName(db: ReturnType<typeof databaseClient>, barcode: string) {
  const rows = await db.query<{ name: string }>(
    'select name from public.off_products where barcode = $1',
    [barcode],
  );
  return rows.rows[0]?.name;
}

async function lookUp(db: ReturnType<typeof databaseClient>, barcode: string): Promise<Lookup> {
  const rows = await db.query<{ result: Lookup }>('select public.lookup_product($1) as result', [
    barcode,
  ]);
  return rows.rows[0]!.result;
}

// The two products as the samples load them.
const { offRyeName, usdaName, usdaList } = await withDatabase(async (db) => {
  const offRyeName = await offName(db, PHOTOGRAPHED);
  const ours = await db.query('select 1 from public.products where barcode = $1', [PHOTOGRAPHED]);
  const onlyOff = offRyeName?.startsWith('Lithuanian Rye Bread') === true && ours.rowCount === 0;
  check(onlyOff, 'Lithuanian Rye Bread is only in off_products', {
    offRyeName,
    inProducts: ours.rowCount,
  });
  const usda = await db.query<{ name: string; snapshot: object }>(
    `select p.name, to_jsonb(s) as snapshot
     from public.products p
     join public.ingredient_snapshots s on s.product_id = p.id and s.source = 'usda'
     where p.barcode = $1`,
    [UNLISTED],
  );
  const listed = usda.rows[0];
  const onlyUsda = listed !== undefined && (await offName(db, UNLISTED)) === undefined;
  check(onlyUsda, `${UNLISTED} has a USDA list, and no row in off_products`, usda.rows);
  // Change nothing unless both are as the samples load them.
  if (!onlyOff || !onlyUsda) process.exit(1);
  return { offRyeName, usdaName: listed.name, usdaList: listed.snapshot };
});

try {
  // A shopper's label photo is published for Lithuanian Rye Bread: store_label_snapshot stores the
  // product with only its barcode. And the USDA list of the other product is removed.
  await withDatabase(async (db) => {
    await db.query(
      `with product as (insert into public.products (barcode) values ($1) returning id)
       insert into public.ingredient_snapshots (product_id, source, source_date, raw_text, fingerprint)
       select id, 'label_photo', current_date, $2, $3 from product`,
      [PHOTOGRAPHED, LABEL, labelFingerprint(LABEL)],
    );
    await db.query(
      `delete from public.ingredient_snapshots s using public.products p
       where s.product_id = p.id and s.source = 'usda' and p.barcode = $1`,
      [UNLISTED],
    );
  });

  const written = importSample();
  check(
    written.startsWith('Written: 1 added or changed, 0 removed'),
    'the import adds the product without a USDA list, and removes nothing',
    written,
  );

  await withDatabase(async (db) => {
    const photographed = await lookUp(db, PHOTOGRAPHED);
    check(
      (await offName(db, PHOTOGRAPHED)) === offRyeName &&
        photographed.product?.name === offRyeName &&
        photographed.ingredients?.source === 'label_photo' &&
        photographed.attribution !== null,
      'a photographed product keeps its Open Food Facts row: the lookup shows its name, with the credit, and the photo’s list',
      photographed,
    );
    const unlisted = await lookUp(db, UNLISTED);
    check(
      (await offName(db, UNLISTED)) !== undefined &&
        unlisted.product?.name === usdaName &&
        unlisted.ingredients?.source === 'open_food_facts' &&
        unlisted.attribution !== null,
      'a product whose USDA list was removed gets its Open Food Facts row, and the lookup falls back to its list',
      unlisted,
    );
  });

  // USDA lists the product again, and the photo is gone, so the other product is only in
  // Open Food Facts again.
  await withDatabase(putBack);
  const restored = importSample();
  check(
    restored.startsWith('Written: 0 added or changed, 1 removed'),
    'once the product has a USDA list again, the import removes its Open Food Facts row',
    restored,
  );
  await withDatabase(async (db) => {
    const unlisted = await lookUp(db, UNLISTED);
    check(
      (await offName(db, UNLISTED)) === undefined &&
        unlisted.ingredients?.source === 'usda' &&
        (await offName(db, PHOTOGRAPHED)) === offRyeName,
      'and the lookup shows its USDA list again, while Lithuanian Rye Bread stays',
      unlisted,
    );
  });
} finally {
  // Whatever failed, leave both products as the samples load them, for the checks after this one.
  await withDatabase(async (db) => {
    await putBack(db);
    await db.query('delete from public.off_products where barcode = $1', [UNLISTED]);
  });
}

/** Removes the photographed product from products, and gives the other its USDA list back. */
async function putBack(db: ReturnType<typeof databaseClient>) {
  await db.query('delete from public.products where barcode = $1', [PHOTOGRAPHED]);
  await db.query(
    `insert into public.ingredient_snapshots
     select * from jsonb_populate_record(null::public.ingredient_snapshots, $1::jsonb)
     on conflict do nothing`,
    [JSON.stringify(usdaList)],
  );
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log('\nAll checks passed.');
