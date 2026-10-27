// Generates data/ingredients-starter.csv from the ingredient database in packages/engine/data.
// The per-diet columns are computed from the categories and diet settings, so they stay
// consistent with the definitions. The data itself is validated by the engine's tests.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = process.argv[2];
const DATA_DIR = join(dirname(fileURLToPath(import.meta.url)), '../packages/engine/data');
const load = (name) => JSON.parse(readFileSync(join(DATA_DIR, name), 'utf8'));

const { diets } = load('diets.json');
const { groups, ingredients } = load('ingredients.json');

const DIETS = Object.fromEntries(diets.map((d) => [d.id, d]));
const GROUP_LABELS = Object.fromEntries(groups.map((g) => [g.id, g.label]));

// ---- verdict logic ----

function excludedSet(diet, settings) {
  const d = DIETS[diet];
  const ex = new Set(d.excluded);
  for (const s of d.settings) if (settings[s.id]) s.categories.forEach((c) => ex.add(c));
  return ex;
}

function verdict(row, ex) {
  const always = row.alwaysContains ?? [];
  const may = row.mayComeFrom ?? [];
  if (always.some((c) => ex.has(c))) return 'No';
  if (may.length === 0) return 'OK';
  const bad = may.filter((c) => ex.has(c));
  if (bad.length === 0) return 'OK';
  if (bad.length === may.length) return 'No';
  return "Can't confirm";
}

function presetSettings(diet, preset) {
  return Object.fromEntries(DIETS[diet].settings.map((s) => [s.id, s.defaults[preset]]));
}

const COLUMNS = [
  { name: 'vegetarian', diet: 'vegetarian', preset: 'default' },
  { name: 'vegan', diet: 'vegan', preset: 'default' },
  { name: 'jain_standard', diet: 'jain', preset: 'standard' },
  { name: 'jain_strict', diet: 'jain', preset: 'strict' },
];

// A setting "matters" for a row if flipping it from the column's preset changes the verdict.
function settingsThatMatter(row) {
  const out = [];
  for (const col of COLUMNS.filter((c) => c.name !== 'jain_strict')) {
    const base = presetSettings(col.diet, col.preset);
    const v0 = verdict(row, excludedSet(col.diet, base));
    for (const s of DIETS[col.diet].settings) {
      const v1 = verdict(row, excludedSet(col.diet, { ...base, [s.id]: !base[s.id] }));
      if (v1 !== v0) {
        const label = `${DIETS[col.diet].label}: ${s.label}`;
        if (!out.includes(label)) out.push(label);
      }
    }
  }
  return out;
}

// ---- output ----

const header = [
  'id',
  'ingredient',
  'group',
  'aliases',
  'always_contains',
  'may_come_from',
  'typical_source_us',
  'concern',
  'how_to_resolve',
  'common_in',
  'notes',
  ...COLUMNS.map((c) => c.name),
  'changes_with_settings',
];

const esc = (v) => {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const lines = [header.join(',')];
const tally = {};
for (const r of ingredients) {
  const verdicts = COLUMNS.map((c) =>
    verdict(r, excludedSet(c.diet, presetSettings(c.diet, c.preset))),
  );
  COLUMNS.forEach((c, i) => {
    tally[c.name] ??= {};
    tally[c.name][verdicts[i]] = (tally[c.name][verdicts[i]] ?? 0) + 1;
  });
  lines.push(
    [
      r.id,
      r.name,
      GROUP_LABELS[r.group],
      r.aliases.join('; '),
      (r.alwaysContains ?? []).join('; '),
      (r.mayComeFrom ?? []).join('; '),
      r.typicalSourceUs,
      r.concern,
      r.howToResolve,
      r.commonIn,
      r.notes,
      ...verdicts,
      settingsThatMatter(r).join('; '),
    ]
      .map(esc)
      .join(','),
  );
}

// UTF-8 BOM so Excel opens it with the right encoding.
writeFileSync(OUT, '﻿' + lines.join('\r\n') + '\r\n', 'utf8');

const aliasCount = new Set(ingredients.flatMap((r) => r.aliases.map((a) => a.toLowerCase()))).size;
const ambiguous = ingredients.filter((r) => r.mayComeFrom?.length).length;
console.log(
  `rows: ${ingredients.length} (ambiguous: ${ambiguous}, definite: ${ingredients.length - ambiguous}), aliases: ${aliasCount}`,
);
for (const [col, t] of Object.entries(tally)) console.log(col, JSON.stringify(t));
