// Loads US products from Open Food Facts that USDA lacks into off_products: the barcode, name,
// brands and ingredient list. It also loads the front-of-package photo of every product we have,
// from USDA or Open Food Facts, into product_photos. Run it after the USDA import, from the
// nightly CSV export.
//
// Usage:
//   npm run off:import -- <en.openfoodfacts.org.products.csv.gz>
//   npm run off:import -- data/off-sample.tsv            (ten real rows, for testing)
//   npm run off:import -- <file> --dry-run               (read and count, without writing)
//
// Download the export from https://static.openfoodfacts.org/data/en.openfoodfacts.org.products.csv.gz
// with a User-Agent that names the app, as Open Food Facts asks. Its data is under the Open
// Database License, so it stays in its own table and the app credits it wherever it appears. Its
// photos are under CC BY-SA 3.0: product_photos keeps only where each is on
// images.openfoodfacts.org, and the app credits Open Food Facts beside them.
//
// What it keeps: products sold in the US, with an ingredient list and a valid barcode (stored as
// normalizeBarcode() gives it), that aren't already in products, and whose list the engine can
// mostly read (at least half the ingredients recognized), which leaves out lists in other
// languages. When a barcode appears twice, the most recently edited product wins. Running it
// again updates what changed and removes products that no longer qualify, such as ones USDA has
// since added. Photos come from products sold in the US with a valid barcode, and only for
// barcodes in products or off_products. It writes to the same database as `npm run usda:import`.
import { Buffer } from 'node:buffer';
import { createReadStream } from 'node:fs';
import process from 'node:process';
import { createInterface } from 'node:readline';
import { createGunzip } from 'node:zlib';
import {
  labelFingerprint,
  matchLabel,
  normalizeBarcode,
  parseLabel,
  type MatchedIngredient,
} from '@isitfoods/engine';
import { databaseClient } from './database';

const BATCH = 1000;
/** A front photo's link in the export: the part kept is where it is, without the size. */
const PHOTO_LINK =
  /^https:\/\/images\.openfoodfacts\.org\/images\/products\/([0-9]+(?:\/[0-9]+)*\/front_[a-z]{2}\.[0-9]+)\.200\.jpg$/;
/** The share of a list's ingredients the engine must recognize. */
const READABLE = 0.5;

interface OffProduct {
  barcode: string;
  code: string;
  name: string | null;
  brands: string | null;
  ingredients: string;
  lastModified: string;
}

interface Photo {
  path: string;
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
  // Barcodes we already have, from USDA or a label photo.
  const known = new Set(
    (await client.query<{ barcode: string }>('select barcode from public.products')).rows.map(
      (r) => r.barcode,
    ),
  );

  // --- Reading ---

  const skipped = { notUs: 0, noIngredients: 0, noBarcode: 0, known: 0, unreadable: 0, noDate: 0 };
  let read = 0;
  let duplicates = 0;
  const products = new Map<string, OffProduct>();
  const photos = new Map<string, Photo>();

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
    // The photo of a product we have, from its most recently edited listing that has one.
    const photo = toPhoto(field);
    if (photo && (product || known.has(photo.barcode))) {
      const earlier = photos.get(photo.barcode);
      if (!(earlier && earlier.lastModified > photo.lastModified)) photos.set(photo.barcode, photo);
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
      `${skipped.known.toLocaleString()} we already have, ` +
      `${skipped.unreadable.toLocaleString()} whose list the engine can't read, and ` +
      `${skipped.noDate.toLocaleString()} without a date.`,
  );
  console.log(
    `${products.size.toLocaleString()} products to keep (${duplicates.toLocaleString()} repeat listings merged).`,
  );
  console.log(`${photos.size.toLocaleString()} products we have with a photo.`);

  // --- Writing ---

  if (!dryRun) {
    const all = [...products.values()];
    await client.query('create temporary table seen (barcode text primary key)');
    let written = 0;
    for (let i = 0; i < all.length; i += BATCH) {
      const batch = all.slice(i, i + BATCH);
      written += await write(batch);
      await client.query('insert into seen select unnest($1::text[])', [
        batch.map((p) => p.barcode),
      ]);
    }
    // Products that no longer qualify, such as ones USDA has since added.
    const removed = await client.query(
      'delete from public.off_products o where not exists (select 1 from seen s where s.barcode = o.barcode)',
    );
    console.log(
      `Written: ${written.toLocaleString()} added or changed, ` +
        `${(removed.rowCount ?? 0).toLocaleString()} removed, ` +
        `${(all.length - written).toLocaleString()} unchanged.`,
    );

    const allPhotos = [...photos.entries()];
    await client.query('create temporary table seen_photos (barcode text primary key)');
    let photosWritten = 0;
    for (let i = 0; i < allPhotos.length; i += BATCH) {
      const batch = allPhotos.slice(i, i + BATCH);
      photosWritten += await writePhotos(batch);
      await client.query('insert into seen_photos select unnest($1::text[])', [
        batch.map(([barcode]) => barcode),
      ]);
    }
    // Photos of products we no longer have, or that Open Food Facts no longer has.
    const photosRemoved = await client.query(
      'delete from public.product_photos p where not exists (select 1 from seen_photos s where s.barcode = p.barcode)',
    );
    console.log(
      `Photos: ${photosWritten.toLocaleString()} added or changed, ` +
        `${(photosRemoved.rowCount ?? 0).toLocaleString()} removed, ` +
        `${(allPhotos.length - photosWritten).toLocaleString()} unchanged.`,
    );
  }

  /** The product's front photo, if it's sold in the US and has a valid barcode and a photo. */
  function toPhoto(field: (name: string) => string): (Photo & { barcode: string }) | undefined {
    const where = PHOTO_LINK.exec(field('image_small_url'))?.[1];
    const barcode = normalizeBarcode(field('code'));
    const seconds = Number(field('last_modified_t'));
    if (!where || !barcode || !(seconds > 0)) return undefined;
    if (!field('countries_tags').split(',').includes('en:united-states')) return undefined;
    // A copy: a piece of the line would keep the whole line, ingredients and all, in memory.
    const copied = Buffer.from(where).toString();
    return { barcode, path: copied, lastModified: new Date(seconds * 1000).toISOString() };
  }

  function toProduct(field: (name: string) => string): OffProduct | undefined {
    const barcode = normalizeBarcode(field('code'));
    const ingredients = field('ingredients_text').replace(/\s+/g, ' ');
    const seconds = Number(field('last_modified_t'));
    if (!field('countries_tags').split(',').includes('en:united-states')) skipped.notUs++;
    else if (!ingredients) skipped.noIngredients++;
    else if (!barcode) skipped.noBarcode++;
    else if (known.has(barcode)) skipped.known++;
    else if (!(seconds > 0)) skipped.noDate++;
    else if (readableShare(ingredients) < READABLE) skipped.unreadable++;
    else {
      return {
        barcode,
        code: field('code'),
        name: field('product_name') || null,
        brands: field('brands') || null,
        ingredients,
        lastModified: new Date(seconds * 1000).toISOString(),
      };
    }
    return undefined;
  }
} finally {
  await client.end();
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

/** Adds new photos, and updates ones Open Food Facts changed. Returns how many it wrote. */
async function writePhotos(batch: [string, Photo][]): Promise<number> {
  const result = await client.query(
    `insert into public.product_photos (barcode, path)
     select * from unnest($1::text[], $2::text[])
     on conflict (barcode) do update set path = excluded.path
       where product_photos.path is distinct from excluded.path`,
    [batch.map(([barcode]) => barcode), batch.map(([, photo]) => photo.path)],
  );
  return result.rowCount ?? 0;
}

/** Adds new products, and updates ones Open Food Facts changed. Returns how many it wrote. */
async function write(batch: OffProduct[]): Promise<number> {
  const result = await client.query(
    `insert into public.off_products
       (barcode, code, name, brands, ingredients_text, fingerprint, last_modified)
     select * from unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[],
       $7::timestamptz[])
     on conflict (barcode) do update
       set code = excluded.code, name = excluded.name, brands = excluded.brands,
           ingredients_text = excluded.ingredients_text, fingerprint = excluded.fingerprint,
           last_modified = excluded.last_modified, imported_at = now()
       where (off_products.code, off_products.name, off_products.brands,
              off_products.ingredients_text, off_products.last_modified)
         is distinct from (excluded.code, excluded.name, excluded.brands,
              excluded.ingredients_text, excluded.last_modified)`,
    [
      batch.map((p) => p.barcode),
      batch.map((p) => p.code),
      batch.map((p) => p.name),
      batch.map((p) => p.brands),
      batch.map((p) => p.ingredients),
      batch.map((p) => labelFingerprint(p.ingredients)),
      batch.map((p) => p.lastModified),
    ],
  );
  return result.rowCount ?? 0;
}
