// Pulls a random sample of US branded-food ingredient lists from USDA FoodData Central, so we can
// measure how much of a real label the ingredient database recognizes.
//
// Usage: npm run usda:sample   (needs USDA_FDC_API_KEY in .env)
//
// The search API returns at most 10,000 results per query, so the sample is spread across
// publication dates: each month (or day, for big months) gets a share of the sample in proportion
// to how many products it has, and random pages are drawn from it. A fixed seed keeps reruns
// stable while the USDA data stays the same.
import { writeFileSync } from 'node:fs';

const API = 'https://api.nal.usda.gov/fdc/v1/foods/search';
const MAX_RESULTS = 10_000;
const PAGE_SIZE = 25;
const TARGET = 5_000;
const FIRST_MONTH = '2019-04';

interface Food {
  fdcId: number;
  gtinUpc?: string;
  brandOwner?: string;
  description?: string;
  publishedDate?: string;
  packageWeight?: string;
  marketCountry?: string;
  ingredients?: string;
}

interface Window {
  from: string;
  to: string;
  hits: number;
}

const out = process.argv[2];
const key = process.env.USDA_FDC_API_KEY;
if (!out) throw new Error('Usage: usda-sample.ts <output.json>');
if (!key) throw new Error('Set USDA_FDC_API_KEY in .env');

const random = mulberry32(20261029);

async function search(
  window: { from: string; to: string },
  pageNumber: number,
  pageSize: number,
  attempt = 1,
): Promise<{ totalHits: number; foods: Food[] }> {
  const res = await fetch(API, {
    method: 'POST',
    headers: { 'X-Api-Key': key!, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      query: `publishedDate:[${window.from} TO ${window.to}]`,
      dataType: ['Branded'],
      pageNumber,
      pageSize,
    }),
  });
  if (res.ok) return (await res.json()) as { totalHits: number; foods: Food[] };
  // The API fails now and then under load; try again a couple of times before giving up.
  if (res.status >= 500 && attempt < 3) {
    await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
    return search(window, pageNumber, pageSize, attempt + 1);
  }
  throw new Error(`USDA search failed (${res.status}): ${await res.text()}`);
}

async function count(from: string, to: string): Promise<Window> {
  return { from, to, hits: (await search({ from, to }, 1, 1)).totalHits };
}

// Months from FoodData Central's first release to now; months over the limit are split into days.
const windows: Window[] = [];
for (const month of months(FIRST_MONTH, new Date().toISOString().slice(0, 7))) {
  const whole = await count(`${month}-01`, lastDay(month));
  if (whole.hits <= MAX_RESULTS) {
    if (whole.hits > 0) windows.push(whole);
    continue;
  }
  for (const day of days(month)) {
    const w = await count(day, day);
    if (w.hits > 0) windows.push(w);
  }
}
const total = windows.reduce((sum, w) => sum + w.hits, 0);
console.log(`${total} branded foods across ${windows.length} publication windows`);

const foods = new Map<string, Food>();
for (const w of windows) {
  const quota = Math.round((TARGET * w.hits) / total);
  const pages = Math.ceil(Math.min(w.hits, MAX_RESULTS) / PAGE_SIZE);
  const fetched: Food[] = [];
  for (const page of shuffle(range(1, pages)).slice(0, Math.ceil(quota / PAGE_SIZE))) {
    fetched.push(...(await search(w, page, PAGE_SIZE)).foods);
  }
  for (const f of shuffle(fetched).slice(0, quota)) {
    if (f.marketCountry !== 'United States' || !f.ingredients?.trim()) continue;
    foods.set(f.gtinUpc || String(f.fdcId), f);
  }
}

const sample = [...foods.values()]
  .sort((a, b) => a.fdcId - b.fdcId)
  .map((f) => ({
    fdcId: f.fdcId,
    gtinUpc: f.gtinUpc ?? null,
    brandOwner: f.brandOwner ?? null,
    description: f.description ?? null,
    publishedDate: f.publishedDate ?? null,
    packageWeight: f.packageWeight ?? null,
    ingredients: f.ingredients!,
  }));
writeFileSync(
  out,
  JSON.stringify(
    {
      source:
        'USDA FoodData Central, Branded Foods (https://fdc.nal.usda.gov). Public domain (CC0 1.0).',
      fetched: new Date().toISOString().slice(0, 10),
      brandedFoods: total,
      foods: sample,
    },
    null,
    1,
  ) + '\n',
);
console.log(`Wrote ${sample.length} US products to ${out}`);

function months(first: string, last: string): string[] {
  const list: string[] = [];
  for (let [y, m] = first.split('-').map(Number) as [number, number]; ; m++) {
    if (m > 12) [y, m] = [y + 1, 1];
    const month = `${y}-${String(m).padStart(2, '0')}`;
    list.push(month);
    if (month === last) return list;
  }
}

function lastDay(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
}

function days(month: string): string[] {
  const last = Number(lastDay(month).slice(-2));
  return range(1, last).map((d) => `${month}-${String(d).padStart(2, '0')}`);
}

function range(from: number, to: number): number[] {
  return Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
}

function shuffle<T>(items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [items[i], items[j]] = [items[j]!, items[i]!];
  }
  return items;
}

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
