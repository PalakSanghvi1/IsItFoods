// Loads US products from Open Food Facts that have no USDA list into off_products: the barcode,
// name, brands, package size and ingredient list. That includes products we have without one: a
// product first stored from a label photo has only its barcode in products, and takes its name,
// brand and size from here, and a product whose USDA list was removed (usda-import.ts removes a
// list it can't separate from package text) falls back to this list. It also loads, for every
// product we have, from USDA or Open Food Facts, its front-of-package photo into product_photos and
// claims such as "gluten free" into product_claims. Run it after the USDA import, from the nightly
// CSV export.
//
// Usage:
//   npm run off:import -- <en.openfoodfacts.org.products.csv.gz>
//   npm run off:import -- data/off-sample.tsv            (eleven real rows, for testing)
//   npm run off:import -- <file> --dry-run               (read and count, without writing)
//
// Download the export from https://static.openfoodfacts.org/data/en.openfoodfacts.org.products.csv.gz
// with a User-Agent that names the app, as Open Food Facts asks. Its data is under the Open
// Database License, so it stays in its own tables and the app credits it wherever it appears. Its
// photos are under CC BY-SA 3.0: product_photos keeps only where each is on
// images.openfoodfacts.org, and the app credits Open Food Facts beside them.
//
// What it keeps: products sold in the US, with an ingredient list and a valid barcode (stored as
// normalizeBarcode() gives it), that have no USDA list in ingredient_snapshots, and whose list the
// engine can mostly read (at least half the ingredients recognized), which leaves out lists in
// other languages. A product with a USDA list is left out to save space: our own lists come before
// Open Food Facts', so its list would never show. Package text caught with a list, such as the
// Nutrition Facts panel or the maker's address, is removed with cleanLabelText(), and a list it
// can't be separated from is left out. When a barcode appears twice, the most recently edited
// product wins. Running it again updates what changed and removes products that no longer
// qualify, such as ones USDA has since listed. Sizes are kept as the package prints them,
// shortened to their first part ("12 oz (340 g)" as "12 oz"). Photos and claims come from products
// sold in the US with a valid barcode, only for barcodes in products or off_products, each from
// the most recently edited listing that has one. Only claims that tell versions of a product apart
// are kept (see CLAIMS); diet claims such as "vegan" are left out, so they never sit next to a
// different verdict from the rules. While it writes it vacuums off_products every 20,000 changed
// rows, so the space is reused. It writes to the same database as `npm run usda:import`. It
// ends by saying how many brand rules have new or changed products, as the USDA import does.
import { Buffer } from 'node:buffer';
import { createReadStream } from 'node:fs';
import process from 'node:process';
import { createInterface } from 'node:readline';
import { createGunzip } from 'node:zlib';
import {
  cleanLabelText,
  labelFingerprint,
  matchLabel,
  normalizeBarcode,
  parseLabel,
  type MatchedIngredient,
} from '@isitfoods/engine';
import { sayBrandRuleNews } from './brand-rule-news';
import { databaseClient } from './database';
import { packageSize } from './package-size';

const BATCH = 1000;
/** How many changed products to write between vacuums. */
const VACUUM_EVERY = 20_000;
/** A front photo's link in the export: the part kept is where it is, without the size. */
const PHOTO_LINK =
  /^https:\/\/images\.openfoodfacts\.org\/images\/products\/([0-9]+(?:\/[0-9]+)*\/front_[a-z]{2}\.[0-9]+)\.200\.jpg$/;
/** The claims product_claims keeps, and the Open Food Facts labels that mean each. */
const CLAIMS: [claim: string, labels: string[]][] = [
  ['gluten_free', ['en:no-gluten', 'en:gluten-free', 'en:certified-gluten-free']],
  ['organic', ['en:organic', 'en:usda-organic', 'en:eu-organic']],
  ['no_added_sugar', ['en:no-added-sugar']],
  ['sugar_free', ['en:no-sugar', 'en:sugar-free']],
  ['lactose_free', ['en:no-lactose', 'en:lactose-free']],
];
/** The share of a list's ingredients the engine must recognize. */
const READABLE = 0.5;

interface OffProduct {
  barcode: string;
  code: string;
  name: string | null;
  brands: string | null;
  size: string | null;
  ingredients: string;
  lastModified: string;
}

/** A photo's path, or claims joined by commas, and when its listing was last edited. */
interface Fact {
  value: string;
  lastModified: string;
}

const path = process.argv.slice(2).find((a) => !a.startsWith('--'));
const dryRun = process.argv.includes('--dry-run');
if (!path) {
  console.error('Usage: npm run off:import -- <products CSV export, or data/off-sample.tsv>');
  process.exit(1);
}

const client = databaseClient();
await client.connect();
try {
  // Every product we have, from USDA or a label photo, and the ones with a USDA list, which are
  // left out of off_products. A product without one keeps its Open Food Facts row.
  const ours = new Set<string>();
  const usdaListed = new Set<string>();
  const stored = await client.query<{ barcode: string; usda_list: boolean }>(
    `select p.barcode, exists (
       select 1 from public.ingredient_snapshots s where s.product_id = p.id and s.source = 'usda'
     ) as usda_list
     from public.products p`,
  );
  for (const { barcode, usda_list } of stored.rows) {
    ours.add(barcode);
    if (usda_list) usdaListed.add(barcode);
  }

  // --- Reading ---

  const skipped = {
    notUs: 0,
    noIngredients: 0,
    noBarcode: 0,
    usdaListed: 0,
    noDate: 0,
    packageText: 0,
    unreadable: 0,
  };
  // Lists that had package text removed.
  const trimmed = new Set<string>();
  let read = 0;
  let duplicates = 0;
  const products = new Map<string, OffProduct>();
  const photos = new Map<string, Fact>();
  const claims = new Map<string, Fact>();

  const input = createReadStream(path);
  const lines = createInterface({
    input: path.endsWith('.gz') ? input.pipe(createGunzip()) : input,
    crlfDelay: Infinity,
  });
  let column: Map<string, number> | undefined;
  for await (const line of lines) {
    if (!column) {
      column = new Map(line.split('\t').map((name, i) => [name, i]));
      continue;
    }
    read++;
    if (read % 1_000_000 === 0) console.log(`Read ${read.toLocaleString()} products...`);
    const fields = line.split('\t');
    const field = (name: string) => fields[column!.get(name) ?? -1]?.trim() ?? '';
    const product = toProduct(field);
    // The photo and claims of a product we have.
    const listing = toListing(field);
    if (listing && (product || ours.has(listing.barcode))) {
      keepNewest(photos, listing.barcode, listing.photo, listing.lastModified);
      keepNewest(claims, listing.barcode, listing.claims, listing.lastModified);
    }
    if (!product) continue;
    const seen = products.get(product.barcode);
    if (seen) {
      duplicates++;
      if (product.lastModified < seen.lastModified) continue;
    }
    products.set(product.barcode, product);
  }

  console.log(`Read ${read.toLocaleString()} Open Food Facts products.`);
  console.log(
    `Skipped ${skipped.notUs.toLocaleString()} not sold in the US, ` +
      `${skipped.noIngredients.toLocaleString()} without ingredients, ` +
      `${skipped.noBarcode.toLocaleString()} without a valid barcode, ` +
      `${skipped.usdaListed.toLocaleString()} with a USDA list, ` +
      `${skipped.noDate.toLocaleString()} without a date, ` +
      `${skipped.packageText.toLocaleString()} whose list can't be separated from other package text, and ` +
      `${skipped.unreadable.toLocaleString()} whose list the engine can't read.`,
  );
  console.log(
    `Package text removed from ${[...trimmed].filter((b) => products.has(b)).length.toLocaleString()} lists kept.`,
  );
  console.log(
    `${products.size.toLocaleString()} products to keep (${duplicates.toLocaleString()} repeat listings merged), ` +
      `${[...products.values()].filter((p) => p.size).length.toLocaleString()} with a size. ` +
      `Products of ours without a USDA list among them: ${[...products.keys()].filter((b) => ours.has(b)).length.toLocaleString()}.`,
  );
  console.log(
    `Products we have with a photo: ${photos.size.toLocaleString()}; with claims: ${claims.size.toLocaleString()}.`,
  );

  if (dryRun) {
    const now = new Set(
      (await client.query<{ barcode: string }>('select barcode from public.off_products')).rows.map(
        (r) => r.barcode,
      ),
    );
    const leaving = [...now].filter((b) => !products.has(b)).length;
    const arriving = [...products.keys()].filter((b) => !now.has(b)).length;
    console.log(
      `Would add ${arriving.toLocaleString()} products, and remove ${leaving.toLocaleString()} ` +
        `of the ${now.size.toLocaleString()} stored now.`,
    );
  }

  // --- Writing ---

  if (!dryRun) {
    const all = [...products.values()];
    await client.query('create temporary table seen (barcode text primary key)');
    let written = 0;
    let refingerprinted = 0;
    let sinceVacuum = 0;
    for (let i = 0; i < all.length; i += BATCH) {
      const batch = all.slice(i, i + BATCH);
      const changed = await write(batch);
      written += changed.written;
      refingerprinted += changed.refingerprinted;
      sinceVacuum += changed.written + changed.refingerprinted;
      await client.query('insert into seen select unnest($1::text[])', [
        batch.map((p) => p.barcode),
      ]);
      if (sinceVacuum >= VACUUM_EVERY) {
        await client.query('vacuum public.off_products');
        sinceVacuum = 0;
      }
    }
    // Products that no longer qualify, such as ones USDA has since listed.
    const removed = await client.query(
      'delete from public.off_products o where not exists (select 1 from seen s where s.barcode = o.barcode)',
    );
    if (sinceVacuum > 0 || (removed.rowCount ?? 0) > 0) {
      await client.query('vacuum public.off_products');
    }
    console.log(
      `Written: ${written.toLocaleString()} added or changed, ` +
        `${(removed.rowCount ?? 0).toLocaleString()} removed, ` +
        `${refingerprinted.toLocaleString()} given only a new fingerprint, ` +
        `${(all.length - written - refingerprinted).toLocaleString()} unchanged.`,
    );

    for (const [label, table, facts] of [
      ['Photos', 'product_photos', photos],
      ['Claims', 'product_claims', claims],
    ] as const) {
      const result = await sync(table, facts);
      console.log(
        `${label}: ${result.written.toLocaleString()} added or changed, ` +
          `${result.removed.toLocaleString()} removed, ` +
          `${(facts.size - result.written).toLocaleString()} unchanged.`,
      );
    }
    await sayBrandRuleNews(client);
  }

  /** The listing's photo and claims, if it's sold in the US with a valid barcode and a date. */
  function toListing(field: (name: string) => string) {
    const barcode = normalizeBarcode(field('code'));
    const seconds = Number(field('last_modified_t'));
    if (!barcode || !(seconds > 0)) return undefined;
    if (!field('countries_tags').split(',').includes('en:united-states')) return undefined;
    const where = PHOTO_LINK.exec(field('image_small_url'))?.[1];
    const labels = new Set(field('labels_tags').split(','));
    const found = CLAIMS.filter(([, tags]) => tags.some((t) => labels.has(t))).map(([c]) => c);
    return {
      barcode,
      // A copy: a piece of the line would keep the whole line, ingredients and all, in memory.
      photo: where ? Buffer.from(where).toString() : undefined,
      claims: found.length > 0 ? found.join(',') : undefined,
      lastModified: new Date(seconds * 1000).toISOString(),
    };
  }

  function toProduct(field: (name: string) => string): OffProduct | undefined {
    const barcode = normalizeBarcode(field('code'));
    const ingredients = field('ingredients_text').replace(/\s+/g, ' ');
    const seconds = Number(field('last_modified_t'));
    if (!field('countries_tags').split(',').includes('en:united-states')) skipped.notUs++;
    else if (!ingredients) skipped.noIngredients++;
    else if (!barcode) skipped.noBarcode++;
    else if (usdaListed.has(barcode)) skipped.usdaListed++;
    else if (!(seconds > 0)) skipped.noDate++;
    else {
      const cleaned = cleanLabelText(ingredients);
      if (!cleaned.usable) skipped.packageText++;
      else if (readableShare(cleaned.text) < READABLE) skipped.unreadable++;
      else {
        if (cleaned.changed) trimmed.add(barcode);
        return {
          barcode,
          code: field('code'),
          name: field('product_name') || null,
          brands: field('brands') || null,
          size: packageSize(field('quantity')),
          ingredients: cleaned.text,
          lastModified: new Date(seconds * 1000).toISOString(),
        };
      }
    }
    return undefined;
  }
} finally {
  await client.end();
}

/** Keeps a product's photo or claims from its most recently edited listing that has them. */
function keepNewest(
  facts: Map<string, Fact>,
  barcode: string,
  value: string | undefined,
  lastModified: string,
) {
  if (value === undefined) return;
  const earlier = facts.get(barcode);
  if (!(earlier && earlier.lastModified > lastModified))
    facts.set(barcode, { value, lastModified });
}

/** The share of the list's ingredients the engine recognizes, counting those with nothing under them. */
function readableShare(text: string): number {
  const statuses: string[] = [];
  const walk = (items: MatchedIngredient[]) => {
    for (const item of items) {
      if (item.children.length > 0) walk(item.children);
      else if (item.status !== 'qualifier' && item.status !== 'section') statuses.push(item.status);
    }
  };
  walk(matchLabel(parseLabel(text)).ingredients);
  return statuses.length === 0
    ? 0
    : statuses.filter((s) => s === 'matched').length / statuses.length;
}

/**
 * Makes product_photos or product_claims hold exactly these, writing only what changed, and
 * removing what Open Food Facts no longer has or we no longer sell.
 */
async function sync(
  table: 'product_photos' | 'product_claims',
  facts: Map<string, Fact>,
): Promise<{ written: number; removed: number }> {
  const column = table === 'product_photos' ? 'path' : 'claims';
  const value = table === 'product_photos' ? 'f.value' : "string_to_array(f.value, ',')";
  const rows = [...facts.entries()];
  await client.query(`create temporary table seen_${table} (barcode text primary key)`);
  let written = 0;
  for (let i = 0; i < rows.length; i += BATCH) {
    const batch = rows.slice(i, i + BATCH);
    const result = await client.query(
      `insert into public.${table} (barcode, ${column})
       select f.barcode, ${value} from unnest($1::text[], $2::text[]) as f (barcode, value)
       on conflict (barcode) do update set ${column} = excluded.${column}
         where ${table}.${column} is distinct from excluded.${column}`,
      [batch.map(([barcode]) => barcode), batch.map(([, fact]) => fact.value)],
    );
    written += result.rowCount ?? 0;
    await client.query(`insert into seen_${table} select unnest($1::text[])`, [
      batch.map(([barcode]) => barcode),
    ]);
  }
  const removed = await client.query(
    `delete from public.${table} t where not exists (select 1 from seen_${table} s where s.barcode = t.barcode)`,
  );
  return { written, removed: removed.rowCount ?? 0 };
}

/**
 * Adds new products, and updates ones Open Food Facts changed. A product whose only difference is
 * its list's fingerprint, after the fingerprint's version changes, gets the new one and keeps its
 * imported_at. Returns how many it added or changed, and how many only got a new fingerprint.
 */
async function write(batch: OffProduct[]): Promise<{ written: number; refingerprinted: number }> {
  const changed = `(off_products.code, off_products.name, off_products.brands, off_products.size,
       off_products.ingredients_text, off_products.last_modified)
     is distinct from (excluded.code, excluded.name, excluded.brands, excluded.size,
       excluded.ingredients_text, excluded.last_modified)`;
  const result = await client.query<{ written: string; refingerprinted: string }>(
    `with written as (
       insert into public.off_products
         (barcode, code, name, brands, size, ingredients_text, fingerprint, last_modified)
       select * from unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[],
         $7::text[], $8::timestamptz[])
       on conflict (barcode) do update
         set code = excluded.code, name = excluded.name, brands = excluded.brands,
             size = excluded.size, ingredients_text = excluded.ingredients_text,
             fingerprint = excluded.fingerprint, last_modified = excluded.last_modified,
             imported_at = case when ${changed} then now() else off_products.imported_at end
         where ${changed} or off_products.fingerprint <> excluded.fingerprint
       returning imported_at = now() as changed
     )
     select count(*) filter (where changed)::text as written,
       count(*) filter (where not changed)::text as refingerprinted
     from written`,
    [
      batch.map((p) => p.barcode),
      batch.map((p) => p.code),
      batch.map((p) => p.name),
      batch.map((p) => p.brands),
      batch.map((p) => p.size),
      batch.map((p) => p.ingredients),
      batch.map((p) => labelFingerprint(p.ingredients)),
      batch.map((p) => p.lastModified),
    ],
  );
  const counts = result.rows[0]!;
  return { written: Number(counts.written), refingerprinted: Number(counts.refingerprinted) };
}
