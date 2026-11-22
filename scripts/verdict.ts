// Checks an ingredient list against one or more diets and prints the verdict and the reasons.
//
// Usage:
//   npm run verdict -- "Water, sugar, natural flavors. Contains: Milk."
//   npm run verdict -- "..." --diet jain-strict --diet vegan
//   npm run verdict -- "..." --diet vegetarian --set veg_avoid_eggs=off
//   npm run verdict -- --file label.txt --all
//   npm run verdict -- "..." --json
//
// Diets: vegetarian, vegan, jain-standard, jain-strict, or all (the default).
// The sentences here are a simple template over the engine's reasons, which use the ingredient
// database's own wording. The app will word them its own way.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  judgeLabel,
  knowledgeBase,
  matchLabel,
  parseLabel,
  type CategoryRef,
  type DietChoice,
  type DietVerdict,
  type IngredientVerdict,
  type Reason,
  type StructureProblem,
  type Verdict,
} from '@isitfoods/engine';

const VERDICT_LABELS: Record<Verdict, string> = {
  yes: 'Yes',
  cant_confirm: "Can't confirm",
  incomplete: 'Incomplete',
  no: 'No',
};

const USAGE = `Usage: npm run verdict -- "ingredient list" [--diet <diet>]... [--set <setting>=on|off]... [--all] [--json]
       npm run verdict -- --file <path> ...
Diets: ${dietNames().join(', ')}, or all (the default)`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    diet: { type: 'string', multiple: true },
    set: { type: 'string', multiple: true },
    file: { type: 'string' },
    all: { type: 'boolean' },
    json: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
});

if (values.help) {
  console.log(USAGE);
  process.exit(0);
}

const text = values.file ? readFileSync(values.file, 'utf8') : positionals.join(' ');
if (text.trim() === '') fail('Give an ingredient list, or --file with one.');

const choices = chooseDiets(values.diet ?? ['all'], values.set ?? []);
const label = matchLabel(parseLabel(text));
const verdicts = choices.map((choice) => judgeLabel(label, choice));

if (values.json) {
  console.log(JSON.stringify(verdicts, null, 2));
} else {
  for (const warning of label.warnings) console.log(`Note: ${warning}`);
  for (const verdict of verdicts) printVerdict(verdict, values.all ?? false);
}

// --- Choosing diets ---

function dietNames(): string[] {
  return knowledgeBase.diets.flatMap((d) =>
    d.presets.length === 1 ? [d.id] : d.presets.map((p) => `${d.id}-${p}`),
  );
}

function chooseDiets(names: string[], settings: string[]): DietChoice[] {
  const wanted = names.flatMap((n) => n.split(',')).map((n) => n.trim().toLowerCase());
  const choices = (wanted.includes('all') ? dietNames() : wanted).map((name): DietChoice => {
    const diet = knowledgeBase.diets.find((d) => d.id === name || name.startsWith(`${d.id}-`));
    const preset =
      diet && name.startsWith(`${diet.id}-`) ? name.slice(diet.id.length + 1) : undefined;
    if (!diet || (preset && !diet.presets.includes(preset))) {
      fail(`Unknown diet "${name}". Diets: ${dietNames().join(', ')}`);
    }
    return { diet: diet.id, ...(preset && { preset }) };
  });

  for (const setting of settings) {
    const [id, value] = setting.split('=');
    if (!id || (value !== 'on' && value !== 'off')) fail(`Write --set as <setting>=on or =off.`);
    const owners = choices.filter((c) =>
      knowledgeBase.diets.find((d) => d.id === c.diet)!.settings.some((s) => s.id === id),
    );
    if (owners.length === 0) fail(`None of the chosen diets has a setting "${id}".`);
    for (const c of owners) c.settings = { ...c.settings, [id]: value === 'on' };
  }
  return choices;
}

// --- Printing ---

function printVerdict(verdict: DietVerdict, all: boolean) {
  const diet = knowledgeBase.diets.find((d) => d.id === verdict.diet)!;
  const name =
    diet.presets.length === 1 ? diet.label : `${diet.label} (${capitalize(verdict.preset)})`;
  console.log(`\n${name}: ${VERDICT_LABELS[verdict.verdict]}`);
  if (verdict.verdict !== 'yes') {
    for (const reason of verdict.reasons) console.log(`  ${describe(reason)}`);
  }
  for (const item of verdict.ingredients) printIngredient(item, all, '  ');
  if (verdict.ruledOutByAllergenStatement.length > 0) {
    const ruledOut = verdict.ruledOutByAllergenStatement
      .map((id) => knowledgeBase.categories.find((c) => c.id === id)?.label ?? id)
      .join('; ');
    console.log(`  (The allergen statement rules out: ${ruledOut})`);
  }
}

function printIngredient(item: IngredientVerdict, all: boolean, indent: string) {
  if (!all && item.verdict === 'yes') return;
  console.log(`${indent}- ${item.text}: ${VERDICT_LABELS[item.verdict]}`);
  for (const reason of item.reasons) {
    console.log(`${indent}    ${describe(reason)}`);
    for (const detail of details(reason)) console.log(`${indent}      ${detail}`);
  }
  for (const child of item.children) printIngredient(child, all, `${indent}    `);
}

function describe(reason: Reason): string {
  switch (reason.kind) {
    case 'contains':
      return `${reason.ingredient.name}: always contains ${categories(reason.categories)}`;
    case 'may_come_from': {
      const head =
        reason.verdict === 'no'
          ? `${reason.ingredient.name}: every possible source is avoided: `
          : `${reason.ingredient.name}: may come from `;
      const fitting = reason.fittingSources ? ` (or from ${names(reason.fittingSources)})` : '';
      return head + categories(reason.categories) + fitting;
    }
    case 'fits':
      return `${reason.ingredient.name}: fits (${categories(reason.categories)})`;
    case 'override':
      return `${reason.ingredient.name}: ${reason.override === 'allow' ? 'allowed' : 'avoided'} by your override`;
    case 'ingredients':
      return reason.ingredients.length > 0
        ? `because of: ${reason.ingredients.join(', ')}`
        : 'everything fits';
    case 'options':
      return `one of: ${reason.ingredients.join(' / ')}`;
    case 'unrecognized':
      return `not in the ingredient database: ${reason.words.join(', ')}`;
    case 'nothing_to_judge':
      return 'no ingredients to judge';
    case 'unclear_structure':
      return `the list may be cut short or misread: ${reason.problems.map(problem).join(', ')}`;
  }
}

function problem(p: StructureProblem): string {
  switch (p.kind) {
    case 'unclosed_bracket':
      return `${p.count} bracket${p.count > 1 ? 's' : ''} never closed`;
    case 'extra_bracket':
      return `a "${p.bracket}" with nothing to close`;
    case 'mismatched_bracket':
      return `a "${p.opened}" closed by a "${p.closed}"`;
    case 'statement_runs_on':
      return `a bracket hides where a statement ends, before what may be ingredients`;
  }
}

/** The database hints and evidence behind an entry's reason. */
function details(reason: Reason): string[] {
  if (!('ingredient' in reason)) return [];
  const lines: string[] = [];
  // Hints only help when it can't be confirmed.
  if (reason.kind === 'may_come_from' && reason.verdict === 'cant_confirm') {
    if (reason.ingredient.typicalSourceUs)
      lines.push(`Usually: ${reason.ingredient.typicalSourceUs}`);
    if (reason.ingredient.howToResolve)
      lines.push(`To settle it: ${reason.ingredient.howToResolve}`);
  }
  for (const rule of reason.rules ?? []) {
    const evidence = rule.evidence.kind.replace(/_/g, ' ');
    lines.push(
      `Verified rule ${rule.id} (${rule.scope} ${rule.scopeId}, ${evidence}, ${rule.evidence.date})`,
    );
  }
  if (reason.ruledOut) lines.push(`The allergen statement rules out: ${names(reason.ruledOut)}`);
  return lines;
}

function categories(refs: CategoryRef[]): string {
  return refs
    .map((c) => {
      if (c.excludedBy?.by === 'diet') return `${c.label} [always avoided]`;
      if (c.excludedBy?.by === 'setting') return `${c.label} [setting: ${c.excludedBy.label}]`;
      if (c.excludedBy?.by === 'override') return `${c.label} [your override]`;
      if (c.allowedByOverride) return `${c.label} [allowed by your override]`;
      return c.label;
    })
    .join('; ');
}

function names(refs: CategoryRef[]): string {
  return refs.map((c) => c.label).join('; ');
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function fail(message: string): never {
  console.error(`${message}\n\n${USAGE}`);
  process.exit(1);
}
