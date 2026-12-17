// Loads USDA FoodData Central's Branded Foods into the database: one product per barcode, with
// its name, brand and package size, and its newest USDA ingredient list. Run it after each USDA
// release (April and October).
//
// Usage:
//   npm run usda:import -- <FoodData_Central_branded_food_json_YYYY-MM-DD.zip>
//   npm run usda:import -- data/usda-sample.json      (the 4,837-product sample, for testing)
//   npm run usda:import -- <file> --dry-run           (read and count, without writing)
//
// It writes to the linked Supabase project with SUPABASE_DB_PASSWORD from .env, or to DATABASE_URL
// (or DB_URL, from `npx supabase status -o env`) when one is set. Running it again is safe: a
// product's USDA list only changes when USDA's text or date does.
//
// What it keeps: barcodes are stored as normalizeBarcode() gives them (zero-padded GTIN-14, with a
// valid check digit), and an 11-digit UPC that USDA listed without its check digit gets it back;
// products without an ingredient list, or sold outside the US, are skipped; when USDA lists a
// barcode more than once, the newest record wins. Lists aren't parsed here: the engine parses them
// on demand, and storing the parsed form would roughly triple the space. Sizes are kept as the
// package prints them, shortened to their first part ("19 oz/538 g" as "19 oz"). Package text
// caught with a list, such as the Nutrition Facts panel or the maker's website, is removed with
// cleanLabelText(); a list it can't be separated from is skipped, and the product's stored USDA
// list removed, so it shows as having no list rather than a wrong one.
//
// The database has little room to spare, and every changed row is written again, so while it
// writes it vacuums products every 20,000 changed rows, so the space is reused.
//
// It ends by saying how many brand rules have new or changed products for the owner to look at, in
// the admin page's review queue (brand-rule-news.ts).
import { closeSync, createReadStream, openSync, readFileSync, readSync } from 'node:fs';
import process from 'node:process';
import type { Readable } from 'node:stream';
import { checkDigit, cleanLabelText, labelFingerprint, normalizeBarcode } from '@isitfoods/engine';
import { sayBrandRuleNews } from './brand-rule-news';
import { databaseClient } from './database';
import { packageSize } from './package-size';
import yauzl from 'yauzl';

const BATCH = 1000;
/** How many changed products to write between vacuums. */
const VACUUM_EVERY = 20_000;

/** The fields we use from a USDA Branded Foods record. The API's sample uses `publishedDate`. */
interface UsdaFood {
  fdcId?: number | string;
  gtinUpc?: string;
  description?: string;
  brandOwner?: string;
  brandName?: string;
  packageWeight?: string;
  ingredients?: string;
  marketCountry?: string;
  modifiedDate?: string;
  publicationDate?: string;
  publishedDate?: string;
  availableDate?: string;
}

interface Product {
  barcode: string;
  fdcId: number;
  name: string | null;
  brandName: string | null;
  brandOwner: string | null;
  size: string | null;
  ingredients: string;
  date: string;
}

const path = process.argv.slice(2).find((a) => !a.startsWith('--'));
const dryRun = process.argv.includes('--dry-run');
if (!path) {
  console.error('Usage: npm run usda:import -- <Branded Foods JSON zip, or data/usda-sample.json>');
  process.exit(1);
}

// --- Reading ---

const skipped = { noBarcode: 0, noIngredients: 0, notUs: 0, noDate: 0 };
// Barcodes whose list can't be separated from other package text, and those that had some removed.
const packageText = new Set<string>();
const trimmed = new Set<string>();
let read = 0;
let duplicates = 0;
const products = new Map<string, Product>();

for await (const food of foods(path)) {
  read++;
  const product = toProduct(food);
  if (!product) continue;
  const seen = products.get(product.barcode);
  if (seen) {
    duplicates++;
    if (product.date < seen.date || (product.date === seen.date && product.fdcId < seen.fdcId)) {
      continue;
    }
  }
  products.set(product.barcode, product);
  if (read % 50000 === 0) console.log(`Read ${read.toLocaleString()} records...`);
}

console.log(`Read ${read.toLocaleString()} USDA records.`);
console.log(
  `Skipped ${skipped.noBarcode.toLocaleString()} without a valid barcode, ` +
    `${skipped.noIngredients.toLocaleString()} without ingredients, ` +
    `${skipped.notUs.toLocaleString()} sold outside the US, and ` +
    `${skipped.noDate.toLocaleString()} without a date.`,
);
// A barcode listed again with a usable list keeps that one.
for (const barcode of products.keys()) packageText.delete(barcode);
console.log(
  `Package text removed from ${[...trimmed].filter((b) => products.has(b)).length.toLocaleString()} lists; ` +
    `${packageText.size.toLocaleString()} lists can't be separated from it.`,
);
console.log(
  `${products.size.toLocaleString()} products (${duplicates.toLocaleString()} repeat listings merged), ` +
    `${[...products.values()].filter((p) => p.size).length.toLocaleString()} with a size.`,
);

// --- Writing ---

if (dryRun) process.exit(0);
const client = databaseClient();
await client.connect();
let productsWritten = 0;
let listsWritten = 0;
let listsRefingerprinted = 0;
let sinceVacuum = 0;
const all = [...products.values()];
try {
  for (let i = 0; i < all.length; i += BATCH) {
    const batch = all.slice(i, i + BATCH);
    const written = await writeProducts(batch);
    productsWritten += written;
    sinceVacuum += written;
    const lists = await writeLists(batch);
    listsWritten += lists.written;
    listsRefingerprinted += lists.refingerprinted;
    if (sinceVacuum >= VACUUM_EVERY) {
      await client.query('vacuum public.products');
      sinceVacuum = 0;
    }
    if ((i / BATCH) % 25 === 24) {
      console.log(
        `Wrote ${(i + batch.length).toLocaleString()} of ${all.length.toLocaleString()}...`,
      );
    }
  }
  if (sinceVacuum > 0) await client.query('vacuum public.products');
  const listsRemoved = await removeLists([...packageText]);
  console.log(
    `Products: ${productsWritten.toLocaleString()} added or changed. ` +
      `Ingredient lists: ${listsWritten.toLocaleString()} added or changed, ` +
      `${listsRefingerprinted.toLocaleString()} given only a new fingerprint, ` +
      `${(all.length - listsWritten - listsRefingerprinted).toLocaleString()} unchanged, ` +
      `${listsRemoved.toLocaleString()} removed because they can't be separated from package text.`,
  );
  await sayBrandRuleNews(client);
} finally {
  await client.end();
}

// --- Helpers ---

/** The records in a Branded Foods JSON zip, an unzipped Branded Foods JSON file, or our sample. */
async function* foods(file: string): AsyncGenerator<UsdaFood> {
  if (file.endsWith('.zip')) {
    yield* arrayItems(await zipEntry(file, '.json'));
    return;
  }
  if (/^\s*\{\s*"source"/.test(firstCharacters(file))) {
    // Our sample from `npm run usda:sample`: { source, fetched, brandedFoods, foods: [...] }.
    const sample = JSON.parse(readFileSync(file, 'utf8')) as { foods: UsdaFood[] };
    yield* sample.foods;
    return;
  }
  yield* arrayItems(createReadStream(file));
}

/** The start of a file, without reading the rest of it. */
function firstCharacters(file: string): string {
  const fd = openSync(file, 'r');
  try {
    const bytes = Buffer.alloc(200);
    return bytes.toString('utf8', 0, readSync(fd, bytes, 0, 200, 0));
  } finally {
    closeSync(fd);
  }
}

/** A read stream for the first entry in a zip whose name ends with `suffix`. */
function zipEntry(file: string, suffix: string): Promise<Readable> {
  return new Promise((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true }, (error, zip) => {
      if (error || !zip) return reject(error ?? new Error(`Can't open ${file}`));
      zip.on('entry', (entry: yauzl.Entry) => {
        if (!entry.fileName.endsWith(suffix)) return zip.readEntry();
        zip.openReadStream(entry, (err, stream) => (err ? reject(err) : resolve(stream)));
      });
      zip.on('end', () => reject(new Error(`No ${suffix} file in ${file}`)));
      zip.readEntry();
    });
  });
}

/**
 * The objects in the file's first array, one at a time, so the 3 GB file never has to fit in
 * memory: {"BrandedFoods": [{...}, {...}]}. Each object is parsed with JSON.parse.
 */
async function* arrayItems(stream: Readable): AsyncGenerator<UsdaFood> {
  stream.setEncoding('utf8');
  let buffer = '';
  let depth = 0;
  let itemDepth = -1; // the depth of the array's items, once the array starts
  let inString = false;
  let escaped = false;
  let start = -1;
  for await (const chunk of stream as AsyncIterable<string>) {
    let i = buffer.length;
    buffer += chunk;
    for (; i < buffer.length; i++) {
      const ch = buffer.charCodeAt(i);
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === 92 /* \ */) escaped = true;
        else if (ch === 34 /* " */) inString = false;
        continue;
      }
      if (ch === 34) inString = true;
      else if (ch === 123 /* { */ || ch === 91 /* [ */) {
        depth++;
        if (ch === 91 && itemDepth < 0) itemDepth = depth + 1;
        else if (ch === 123 && depth === itemDepth) start = i;
      } else if (ch === 125 /* } */ || ch === 93 /* ] */) {
        if (ch === 125 && depth === itemDepth && start >= 0) {
          yield JSON.parse(buffer.slice(start, i + 1)) as UsdaFood;
          start = -1;
        }
        depth--;
      }
    }
    // Keep only the object that isn't finished yet.
    if (start >= 0) {
      buffer = buffer.slice(start);
      start = 0;
    } else buffer = '';
  }
}

function toProduct(food: UsdaFood): Product | undefined {
  const barcode = barcodeOf(food.gtinUpc);
  const ingredients = food.ingredients?.replace(/\s+/g, ' ').trim();
  const date = isoDate(
    food.modifiedDate ?? food.publicationDate ?? food.publishedDate ?? food.availableDate,
  );
  if (!barcode) skipped.noBarcode++;
  else if (!ingredients) skipped.noIngredients++;
  else if (food.marketCountry && !/^united states/i.test(food.marketCountry)) skipped.notUs++;
  else if (!date) skipped.noDate++;
  else {
    const cleaned = cleanLabelText(ingredients);
    if (!cleaned.usable) packageText.add(barcode);
    else {
      if (cleaned.changed) trimmed.add(barcode);
      return product(barcode, cleaned.text, date, food);
    }
  }
  return undefined;
}

/** Removes the stored USDA lists of these barcodes. Returns how many it removed. */
async function removeLists(barcodes: string[]): Promise<number> {
  if (barcodes.length === 0) return 0;
  const result = await client.query(
    `delete from public.ingredient_snapshots s using public.products p
     where s.product_id = p.id and s.source = 'usda' and p.barcode = any($1::text[])`,
    [barcodes],
  );
  return result.rowCount ?? 0;
}

function product(barcode: string, ingredients: string, date: string, food: UsdaFood): Product {
  return {
    barcode,
    fdcId: Number(food.fdcId ?? 0),
    name: food.description?.trim() || null,
    brandName: food.brandName?.trim() || null,
    brandOwner: food.brandOwner?.trim() || null,
    size: packageSize(food.packageWeight),
    ingredients,
    date,
  };
}

/** The barcode in the stored form, giving back the check digit USDA often leaves off a UPC. */
function barcodeOf(raw: string | undefined): string | undefined {
  const digits = (raw ?? '').replace(/\D/g, '');
  const barcode = normalizeBarcode(digits);
  if (barcode || digits.length !== 11) return barcode;
  return normalizeBarcode(digits + checkDigit(digits));
}

/** "2019-04-01" or "4/1/2019" as "2019-04-01". */
function isoDate(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw.trim());
  if (us) return `${us[3]}-${us[1]!.padStart(2, '0')}-${us[2]!.padStart(2, '0')}`;
  return undefined;
}

/** Adds new products, and updates names, brands and sizes that changed. Returns how many it wrote. */
async function writeProducts(batch: Product[]): Promise<number> {
  const result = await client.query(
    `insert into public.products (barcode, name, brand_name, brand_owner, size)
     select * from unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[])
     on conflict (barcode) do update
       set name = excluded.name, brand_name = excluded.brand_name, brand_owner = excluded.brand_owner,
           size = excluded.size
       where (products.name, products.brand_name, products.brand_owner, products.size)
         is distinct from (excluded.name, excluded.brand_name, excluded.brand_owner, excluded.size)`,
    [
      batch.map((p) => p.barcode),
      batch.map((p) => p.name),
      batch.map((p) => p.brandName),
      batch.map((p) => p.brandOwner),
      batch.map((p) => p.size),
    ],
  );
  return result.rowCount ?? 0;
}

/**
 * Adds each product's USDA list, or updates it when USDA's text or date changed. Text that differs
 * only in spacing, which the parser and the label fingerprint ignore, isn't a change. Only a
 * changed list is dated now, which can make it the product's newest list. A list whose only
 * difference is its fingerprint, after the fingerprint's version changes, gets the new one and
 * keeps its date. Returns how many lists it added or changed, and how many only got a new
 * fingerprint.
 */
async function writeLists(batch: Product[]): Promise<{ written: number; refingerprinted: number }> {
  const changed = `(public.label_text_key(ingredient_snapshots.raw_text)
       <> public.label_text_key(excluded.raw_text)
     or ingredient_snapshots.source_date <> excluded.source_date)`;
  const result = await client.query<{ written: string; refingerprinted: string }>(
    `with written as (
       insert into public.ingredient_snapshots
         (product_id, source, source_ref, source_date, raw_text, fingerprint)
       select p.id, 'usda', s.ref, s.day, s.ingredients, s.fingerprint
       from unnest($1::text[], $2::text[], $3::date[], $4::text[], $5::text[])
         as s (barcode, ref, day, ingredients, fingerprint)
       join public.products p on p.barcode = s.barcode
       on conflict (product_id, source) where source in ('usda', 'open_food_facts') do update
         set source_ref = excluded.source_ref, source_date = excluded.source_date,
             raw_text = excluded.raw_text, fingerprint = excluded.fingerprint,
             parsed = case when ${changed} then null else ingredient_snapshots.parsed end,
             created_at = case when ${changed} then now() else ingredient_snapshots.created_at end
         where ${changed} or ingredient_snapshots.fingerprint <> excluded.fingerprint
       returning created_at = now() as changed
     )
     select count(*) filter (where changed)::text as written,
       count(*) filter (where not changed)::text as refingerprinted
     from written`,
    [
      batch.map((p) => p.barcode),
      batch.map((p) => String(p.fdcId)),
      batch.map((p) => p.date),
      batch.map((p) => p.ingredients),
      batch.map((p) => labelFingerprint(p.ingredients)),
    ],
  );
  const counts = result.rows[0]!;
  return { written: Number(counts.written), refingerprinted: Number(counts.refingerprinted) };
}
