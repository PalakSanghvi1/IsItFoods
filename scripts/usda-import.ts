// Loads USDA FoodData Central's Branded Foods into the database: one product per barcode, with
// its newest USDA ingredient list. Run it after each USDA release (April and October).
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
// on demand, and storing the parsed form would roughly triple the space.
import { closeSync, createReadStream, openSync, readFileSync, readSync } from 'node:fs';
import process from 'node:process';
import type { Readable } from 'node:stream';
import { checkDigit, labelFingerprint, normalizeBarcode } from '@isitfoods/engine';
import pg from 'pg';
import yauzl from 'yauzl';

const BATCH = 1000;

/** The fields we use from a USDA Branded Foods record. The API's sample uses `publishedDate`. */
interface UsdaFood {
  fdcId?: number | string;
  gtinUpc?: string;
  description?: string;
  brandOwner?: string;
  brandName?: string;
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
console.log(
  `${products.size.toLocaleString()} products (${duplicates.toLocaleString()} repeat listings merged).`,
);

// --- Writing ---

if (dryRun) process.exit(0);
const client = new pg.Client(connection());
await client.connect();
let productsWritten = 0;
let listsWritten = 0;
const all = [...products.values()];
try {
  for (let i = 0; i < all.length; i += BATCH) {
    const batch = all.slice(i, i + BATCH);
    productsWritten += await writeProducts(batch);
    listsWritten += await writeLists(batch);
    if ((i / BATCH) % 25 === 24) {
      console.log(
        `Wrote ${(i + batch.length).toLocaleString()} of ${all.length.toLocaleString()}...`,
      );
    }
  }
} finally {
  await client.end();
}
console.log(
  `Products: ${productsWritten.toLocaleString()} added or changed. ` +
    `Ingredient lists: ${listsWritten.toLocaleString()} added or changed, ` +
    `${(all.length - listsWritten).toLocaleString()} unchanged.`,
);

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
  else return product(barcode, ingredients, date, food);
  return undefined;
}

function product(barcode: string, ingredients: string, date: string, food: UsdaFood): Product {
  return {
    barcode,
    fdcId: Number(food.fdcId ?? 0),
    name: food.description?.trim() || null,
    brandName: food.brandName?.trim() || null,
    brandOwner: food.brandOwner?.trim() || null,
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

/**
 * DATABASE_URL or DB_URL, or else the linked project's pooler with the password from .env. The
 * hosted connection is encrypted, but its certificate isn't checked, because Supabase signs it
 * with its own certificate authority.
 */
function connection(): pg.ClientConfig {
  const local = process.env.DATABASE_URL ?? process.env.DB_URL;
  if (local) {
    const url = new URL(local);
    const isLocal = ['127.0.0.1', 'localhost'].includes(url.hostname);
    return { connectionString: local, ssl: isLocal ? false : { rejectUnauthorized: false } };
  }
  const password = process.env.SUPABASE_DB_PASSWORD;
  if (!password) throw new Error('Add SUPABASE_DB_PASSWORD to .env, or set DATABASE_URL.');
  let pooler: string;
  try {
    pooler = readFileSync('supabase/.temp/pooler-url', 'utf8').trim();
  } catch {
    throw new Error('Link the project first: npx supabase link --project-ref <ref>');
  }
  const url = new URL(pooler);
  url.password = password;
  return { connectionString: url.toString(), ssl: { rejectUnauthorized: false } };
}

/** Adds new products, and updates names and brands that changed. Returns how many it wrote. */
async function writeProducts(batch: Product[]): Promise<number> {
  const result = await client.query(
    `insert into public.products (barcode, name, brand_name, brand_owner)
     select * from unnest($1::text[], $2::text[], $3::text[], $4::text[])
     on conflict (barcode) do update
       set name = excluded.name, brand_name = excluded.brand_name, brand_owner = excluded.brand_owner
       where (products.name, products.brand_name, products.brand_owner)
         is distinct from (excluded.name, excluded.brand_name, excluded.brand_owner)`,
    [
      batch.map((p) => p.barcode),
      batch.map((p) => p.name),
      batch.map((p) => p.brandName),
      batch.map((p) => p.brandOwner),
    ],
  );
  return result.rowCount ?? 0;
}

/** Adds each product's USDA list, or updates it when USDA's text or date changed. */
async function writeLists(batch: Product[]): Promise<number> {
  const result = await client.query(
    `insert into public.ingredient_snapshots
       (product_id, source, source_ref, source_date, raw_text, fingerprint)
     select p.id, 'usda', s.ref, s.day, s.ingredients, s.fingerprint
     from unnest($1::text[], $2::text[], $3::date[], $4::text[], $5::text[])
       as s (barcode, ref, day, ingredients, fingerprint)
     join public.products p on p.barcode = s.barcode
     on conflict (product_id, source) where source in ('usda', 'open_food_facts') do update
       set source_ref = excluded.source_ref, source_date = excluded.source_date,
           raw_text = excluded.raw_text, fingerprint = excluded.fingerprint, parsed = null,
           created_at = now()
       where ingredient_snapshots.fingerprint <> excluded.fingerprint
         or ingredient_snapshots.source_date <> excluded.source_date`,
    [
      batch.map((p) => p.barcode),
      batch.map((p) => String(p.fdcId)),
      batch.map((p) => p.date),
      batch.map((p) => p.ingredients),
      batch.map((p) => labelFingerprint(p.ingredients)),
    ],
  );
  return result.rowCount ?? 0;
}
