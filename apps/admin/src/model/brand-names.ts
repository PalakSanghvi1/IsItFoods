/**
 * Picking a brand's names and makers for a brand rule, from those in our data. Similar names are
 * often other companies, and one name can be two makers' (a dairy and a jerky company), so each
 * shows how many products it has and a few of them. Plain and tested.
 */
import type { BrandName } from '../api/types.ts';

export interface Choice {
  /** As our data prints it, in lower case. */
  text: string;
  products: number;
  /** A few of the products' names. */
  examples: string[];
}

const EXAMPLES = 3;

/** The names found, those with the most products first. */
export function nameChoices(rows: readonly BrandName[]): Choice[] {
  return grouped(rows, (r) => r.brand);
}

/**
 * The makers of the products with the ticked names, and how many of those products name none, which
 * a brand rule takes in whatever its makers.
 */
export function makerChoices(
  rows: readonly BrandName[],
  names: ReadonlySet<string>,
): { makers: Choice[]; unnamed: number } {
  const ours = rows.filter((r) => names.has(r.brand));
  return {
    makers: grouped(
      ours.filter((r) => r.maker !== null),
      (r) => r.maker!,
    ),
    unnamed: total(ours.filter((r) => r.maker === null)),
  };
}

/** What another search found, with what was found before, so a brand with two spellings can have both. */
export function withFound(
  before: readonly BrandName[],
  found: readonly BrandName[],
  ticked: ReadonlySet<string>,
): BrandName[] {
  const key = (r: BrandName) => JSON.stringify([r.brand, r.maker]);
  const now = new Set(found.map(key));
  return [...found, ...before.filter((r) => ticked.has(r.brand) && !now.has(key(r)))];
}

function grouped(rows: readonly BrandName[], by: (row: BrandName) => string): Choice[] {
  const groups = new Map<string, BrandName[]>();
  for (const row of rows) groups.set(by(row), [...(groups.get(by(row)) ?? []), row]);
  return [...groups]
    .map(([text, of]) => ({ text, products: total(of), examples: examplesOf(of) }))
    .sort((a, b) => b.products - a.products || (a.text < b.text ? -1 : 1));
}

/** One from each row in turn, so the odd one out among several makers shows. */
function examplesOf(rows: readonly BrandName[]): string[] {
  const found = new Set<string>();
  for (let i = 0; i < EXAMPLES; i++) {
    for (const row of rows) {
      const example = row.examples[i];
      if (example !== undefined && found.size < EXAMPLES) found.add(example);
    }
  }
  return [...found];
}

function total(rows: readonly BrandName[]): number {
  return rows.reduce((sum, r) => sum + r.products, 0);
}
