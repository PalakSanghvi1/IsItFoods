// Checks, through the real API of a local Supabase, that a known US barcode returns its USDA
// ingredients, after `scripts/usda-import.ts` has loaded data/usda-sample.json. It signs in
// anonymously, as every install will. CI runs it.
//
// Usage:
//   npx supabase status -o env > supabase.env
//   npx tsx --env-file=supabase.env scripts/check-product-lookup.ts
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { checkDigit, normalizeBarcode } from '@isitfoods/engine';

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

if (failures > 0) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log('\nAll checks passed.');
