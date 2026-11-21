// Checks, through the real API of a local Supabase, that known US barcodes return their USDA or
// Open Food Facts ingredients and that names find products, after `scripts/usda-import.ts` and
// `scripts/off-import.ts` have loaded data/usda-sample.json and data/off-sample.tsv. It signs in
// anonymously, as every install will. CI runs it.
//
// Usage:
//   npx supabase status -o env > supabase.env
//   npx tsx --env-file=supabase.env scripts/check-product-lookup.ts
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { checkDigit, normalizeBarcode } from '@isitfoods/engine';
import { packageSize } from './package-size';

const api = process.env.API_URL;
const publicKey = process.env.ANON_KEY ?? process.env.PUBLISHABLE_KEY;
if (!api || !publicKey) {
  console.error('Run with the variables from `npx supabase status -o env`.');
  process.exit(1);
}
if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(api)) {
  console.error(`This check only runs against a local Supabase, not ${api}.`);
  process.exit(1);
}

interface SampleFood {
  gtinUpc: string;
  description: string;
  packageWeight: string | null;
  ingredients: string;
}
const sample = JSON.parse(readFileSync('data/usda-sample.json', 'utf8')) as { foods: SampleFood[] };

let failures = 0;
function check(ok: boolean, what: string, detail: unknown) {
  console.log(`${ok ? 'ok    ' : 'FAILED'} ${what}`);
  if (!ok) {
    console.log(`       got: ${JSON.stringify(detail)}`);
    failures++;
  }
}

const signIn = await fetch(`${api}/auth/v1/signup`, {
  method: 'POST',
  headers: { apikey: publicKey, 'Content-Type': 'application/json' },
  body: '{}',
});
const token = ((await signIn.json()) as { access_token?: string }).access_token;
check(signIn.status === 200 && typeof token === 'string', 'sign in anonymously', signIn.status);
if (!token) process.exit(1);
const headers = { apikey: publicKey, Authorization: `Bearer ${token}` };

interface Found {
  name: string;
  ingredient_snapshots: { source: string; source_date: string; raw_text: string }[];
}
async function lookUp(barcode: string): Promise<Found[]> {
  const select = 'name,ingredient_snapshots(source,source_date,raw_text)';
  const res = await fetch(`${api}/rest/v1/products?barcode=eq.${barcode}&select=${select}`, {
    headers,
  });
  return (await res.json()) as Found[];
}

// A UPC as printed on the package, and as the phone's scanner reports it.
const first = sample.foods[0]!;
for (const scanned of [first.gtinUpc, `0${first.gtinUpc}`]) {
  const found = await lookUp(normalizeBarcode(scanned)!);
  const list = found[0]?.ingredient_snapshots[0];
  check(
    found.length === 1 &&
      list?.source === 'usda' &&
      list.raw_text === first.ingredients.replace(/\s+/g, ' ').trim(),
    `barcode ${scanned} returns its USDA ingredients`,
    found,
  );
}

// A UPC that USDA listed without its check digit is found under the full barcode.
const short = sample.foods.find((f) => f.gtinUpc.length === 11 && !normalizeBarcode(f.gtinUpc))!;
const repaired = await lookUp(normalizeBarcode(short.gtinUpc + checkDigit(short.gtinUpc))!);
check(
  repaired[0]?.name === short.description,
  `a UPC listed without its check digit (${short.gtinUpc}) is found under the full barcode`,
  repaired,
);

const count = await fetch(`${api}/rest/v1/products?select=barcode`, {
  method: 'HEAD',
  headers: { ...headers, Prefer: 'count=exact' },
});
const total = Number(count.headers.get('content-range')?.split('/')[1]);
check(total === 4824, 'all 4,824 sample products with a valid barcode are there', total);

// Open Food Facts, after `scripts/off-import.ts` has loaded data/off-sample.tsv: eleven real rows,
// one or more per case. Contains data from Open Food Facts, available under the ODbL.
async function inOpenFoodFacts(code: string): Promise<{ name: string }[]> {
  const res = await fetch(
    `${api}/rest/v1/off_products?barcode=eq.${normalizeBarcode(code) ?? code}&select=name`,
    { headers },
  );
  return (await res.json()) as { name: string }[];
}
for (const [code, name] of [
  ['0000111301201', 'Canola Harvest'],
  ['0000111301263', 'Canola harvest'],
  ['0000127534587', 'Lithuanian Rye Bread'],
  ['0000159487776', 'Magic Stars Chocolates'],
]) {
  const found = await inOpenFoodFacts(code!);
  check(
    found.length === 1 && found[0]!.name.startsWith(name!),
    `${name}, which USDA lacks, is found in Open Food Facts`,
    found,
  );
}
for (const [code, why] of [
  ['0000236598784', 'is already in products, from USDA'],
  ['0013409351505', 'has its ingredients in Norwegian'],
  ['0000101209159', "isn't sold in the US"],
  ['0000790310044', 'has no ingredient list'],
]) {
  const found = await inOpenFoodFacts(code!);
  check(found.length === 0, `a product that ${why} isn't imported`, found);
}

// The barcode lookup the app calls (lookup_product), with a scanned barcode normalized first.
interface Lookup {
  found: boolean;
  product: { name: string; size: string | null; claims: string[] | null } | null;
  ingredients: { text: string; source: string; source_date: string } | null;
  check_label: boolean;
  check_label_reasons: string[];
  attribution: { text: string; url: string } | null;
  photo: string | null;
}
async function lookUpBarcode(scanned: string): Promise<{ status: number; body: Lookup }> {
  const res = await fetch(`${api}/rest/v1/rpc/lookup_product`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ barcode: normalizeBarcode(scanned) }),
  });
  return { status: res.status, body: (await res.json()) as Lookup };
}

const usdaLookup = await lookUpBarcode(`0${first.gtinUpc}`);
check(
  usdaLookup.status === 200 &&
    usdaLookup.body.found &&
    usdaLookup.body.ingredients?.source === 'usda' &&
    usdaLookup.body.ingredients.text === first.ingredients.replace(/\s+/g, ' ').trim() &&
    usdaLookup.body.check_label &&
    usdaLookup.body.check_label_reasons.includes('database') &&
    usdaLookup.body.attribution === null,
  'the lookup returns a USDA product, its list and its date, and suggests checking the label',
  usdaLookup,
);

const offLookup = await lookUpBarcode('0000127534587');
check(
  offLookup.body.found &&
    offLookup.body.product?.name === 'Lithuanian Rye Bread' &&
    offLookup.body.ingredients?.source === 'open_food_facts' &&
    offLookup.body.attribution?.text.startsWith('Contains data from Open Food Facts') === true,
  'the lookup falls back to Open Food Facts, with its credit',
  offLookup,
);

// Photos, from the sample's image_small_url column: only for products we have.
const usdaPhoto = await lookUpBarcode('7411000507780');
check(
  usdaPhoto.body.ingredients?.source === 'usda' &&
    usdaPhoto.body.photo === '741/100/050/7780/front_en.6',
  'a USDA product gets its package photo from Open Food Facts',
  usdaPhoto,
);
const offPhoto = await lookUpBarcode('0000159487776');
check(
  offPhoto.body.photo === '000/015/948/7776/front_en.3',
  'so does an Open Food Facts product',
  offPhoto,
);
check(offLookup.body.photo === null, 'a product without a photo has none', offLookup);
const photoRows = await fetch(`${api}/rest/v1/product_photos?select=barcode`, { headers });
const photoCount = ((await photoRows.json()) as unknown[]).length;
check(
  photoCount === 3,
  "photos of products we don't have, such as ones not sold in the US, aren't kept",
  photoCount,
);

// Sizes and claims, which tell look-alikes apart.
// One listed once, so no other listing of its barcode can win.
const sized = sample.foods.find(
  (f) =>
    f.packageWeight &&
    normalizeBarcode(f.gtinUpc) &&
    sample.foods.filter((g) => g.gtinUpc === f.gtinUpc).length === 1,
)!;
const sizedLookup = await lookUpBarcode(sized.gtinUpc);
check(
  sizedLookup.body.product?.size === packageSize(sized.packageWeight),
  `a USDA product carries its package size ("${sized.packageWeight}")`,
  sizedLookup,
);
const glutenFree = await lookUpBarcode('0044000083779');
check(
  glutenFree.body.product?.size === '9.75 oz' &&
    JSON.stringify(glutenFree.body.product.claims) === '["gluten_free"]' &&
    glutenFree.body.attribution !== null,
  'an Open Food Facts product carries its size and claims, with the credit',
  glutenFree,
);
check(offLookup.body.product?.claims === null, 'a product without claims has none', offLookup);
const claimRows = await fetch(`${api}/rest/v1/product_claims?select=barcode`, { headers });
const claimCount = ((await claimRows.json()) as unknown[]).length;
check(
  claimCount === 1,
  'only claims that tell versions apart are kept, and only for products we have',
  claimCount,
);

const unknown = await lookUpBarcode('036000291452');
check(
  !unknown.body.found && unknown.body.check_label_reasons[0] === 'missing',
  "an unknown barcode isn't found, and the lookup suggests photographing the label",
  unknown,
);

// Name search (search_products), the fallback when there's no barcode.
interface SearchResult {
  barcode: string;
  name: string;
  brand: string | null;
  has_ingredients: boolean;
  source: string | null;
  source_date: string | null;
  photo: string | null;
  size: string | null;
  claims: string[] | null;
}
async function searchByName(
  text: string,
  auth: Record<string, string> = headers,
): Promise<{ status: number; body: SearchResult[] }> {
  const res = await fetch(`${api}/rest/v1/rpc/search_products`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ search: text }),
  });
  return { status: res.status, body: (await res.json()) as SearchResult[] };
}

const byName = await searchByName(first.description.toLowerCase());
check(
  byName.status === 200 &&
    byName.body.some(
      (r) =>
        r.barcode === normalizeBarcode(first.gtinUpc) && r.has_ingredients && r.source === 'usda',
    ),
  `searching "${first.description.toLowerCase()}" finds it, with where its list came from`,
  byName,
);

const whileTyping = await searchByName('lithuanian rye bre');
check(
  whileTyping.body.some((r) => r.name === 'Lithuanian Rye Bread' && r.source === 'open_food_facts'),
  'a half-typed name finds an Open Food Facts product',
  whileTyping,
);

const withPhoto = await searchByName('refried red silk');
check(
  withPhoto.body.some(
    (r) => r.barcode === '07411000507780' && r.photo === '741/100/050/7780/front_en.6',
  ),
  'a search result carries its package photo',
  withPhoto,
);

const cookie = await searchByName('chips ahoy chewy');
check(
  cookie.body.some(
    (r) =>
      r.barcode === '00044000083779' &&
      r.size === '9.75 oz' &&
      JSON.stringify(r.claims) === '["gluten_free"]',
  ),
  'a search result carries its size and claims',
  cookie,
);

const noMatch = await searchByName('zzqxv');
check(
  noMatch.status === 200 && noMatch.body.length === 0,
  'a name nothing has finds nothing',
  noMatch,
);

const signedOut = await searchByName('bread', { apikey: publicKey });
check(signedOut.status >= 400, "without a session, products can't be searched", signedOut.status);

if (failures > 0) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log('\nAll checks passed.');
