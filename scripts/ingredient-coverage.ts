// Runs every label in a sample through the parser and matcher, and ranks the ingredients the
// database doesn't recognize by how many products they appear in.
//
// Usage: npm run coverage:ingredients
import { readFileSync, writeFileSync } from 'node:fs';
import { matchLabel, parseLabel, type MatchedIngredient } from '@isitfoods/engine';
import { phraseKey } from '../packages/engine/src/matcher/normalize';

const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error('Usage: ingredient-coverage.ts <sample.json> <report.csv>');

const sample = JSON.parse(readFileSync(input, 'utf8')) as { foods: { ingredients: string }[] };

interface Missing {
  name: string;
  /** "unknown": nothing matched. "leftover": the words left over in a partial match. */
  kind: 'unknown' | 'leftover';
  products: number;
  example: string;
}

const missing = new Map<string, Missing>();
let complete = 0;
let mentions = 0;
let recognizedMentions = 0;

for (const food of sample.foods) {
  const seen = new Set<string>();
  const note = (name: string, kind: Missing['kind'], example: string) => {
    const key = `${kind}:${phraseKey(name)}`;
    if (seen.has(key)) return;
    seen.add(key);
    const entry = missing.get(key) ?? { name: name.toLowerCase(), kind, products: 0, example };
    entry.products++;
    missing.set(key, entry);
  };

  // An ingredient is recognized when it matched and so did its sub-ingredients, or when it didn't
  // match but its sub-ingredients say what it is ("enriched flour (wheat flour, niacin, ...)").
  // A section header is judged by the items under it.
  const recognized = (item: MatchedIngredient): boolean => {
    if (item.status === 'qualifier') return true;
    const children = item.children.map(recognized).every(Boolean);
    if (item.status === 'section') return children;
    mentions++;
    const ok =
      (item.status === 'matched' && children) ||
      (item.status === 'unknown' && item.children.length > 0 && children);
    if (ok) recognizedMentions++;
    else if (item.status === 'unknown' && item.children.length === 0)
      note(item.text, 'unknown', item.text);
    else if (item.status === 'partial') {
      for (const word of item.unrecognized) note(word, 'leftover', item.text);
    }
    return ok;
  };

  const label = matchLabel(parseLabel(food.ingredients));
  if (label.ingredients.map(recognized).every(Boolean) && label.ingredients.length > 0) complete++;
}

const ranked = [...missing.values()].sort(
  (a, b) => b.products - a.products || a.name.localeCompare(b.name),
);
const csv = [
  'rank,name,kind,products,example',
  ...ranked.map((m, i) => [i + 1, m.name, m.kind, m.products, m.example].map(cell).join(',')),
];
writeFileSync(output, csv.join('\n') + '\n');

const pct = (n: number, of: number) => `${((100 * n) / of).toFixed(1)}%`;
console.log(`Products: ${sample.foods.length}`);
console.log(`Every ingredient recognized: ${complete} (${pct(complete, sample.foods.length)})`);
console.log(`Ingredient mentions recognized: ${pct(recognizedMentions, mentions)} of ${mentions}`);
console.log(`Distinct names not recognized: ${ranked.length}. Ranked list in ${output}`);

function cell(value: string | number): string {
  const s = String(value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
