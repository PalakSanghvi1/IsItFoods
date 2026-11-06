// The label-reading test (build plan step 2.1). Sends each photo in data/label-test to Claude
// Haiku 5.5 and Claude Sonnet 5.5 with the label-reading prompt and its fixed output format, then
// scores each read against the owner's checked list and records what it cost.
//
// A read is scored two ways, because the app could use either:
// - "from the text": the model's transcription, through the engine's own parser
// - "from the tree": the model's own ingredient tree, with its allergen lists, for prompt
//   versions that ask for one (version 1 does)
// Each is compared with the checked list, ingredient by ingredient, and by the verdict the engine
// gives for each diet. A read that gives a kinder verdict than the checked list is the costly
// mistake, so the report counts those separately. The same photo can read differently each time,
// so --runs reads each one several times.
//
// Usage:
//   npm run label:test                                  both models, medium effort, every label
//   npm run label:test -- --model claude-haiku-5-5 --label 01-penne
//   npm run label:test -- --effort low --effort medium --runs 3
//   npm run label:test -- --rescore                     score the saved reads again, without Claude
//
// Reads are saved in data/label-test/results/reads.json. A new run replaces the reads it repeats,
// drops any made with an earlier draft of the same prompt version, and keeps the rest, so the
// report can compare prompt versions. The report goes to data/label-test/results/report.md.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import Anthropic from '@anthropic-ai/sdk';
import {
  judgeLabel,
  matchLabel,
  parseLabel,
  VERDICTS,
  worstVerdict,
  type DietChoice,
  type ParsedIngredient,
  type ParsedLabel,
  type Verdict,
} from '@isitfoods/engine';
import {
  LABEL_PROMPT_FINGERPRINT,
  LABEL_PROMPT_VERSION,
  LABEL_READ_SCHEMA,
  LABEL_READING_INSTRUCTIONS,
  type LabelRead,
} from '../supabase/functions/_shared/label-reading';

const SET_DIR = 'data/label-test';
const RESULTS_DIR = `${SET_DIR}/results`;
const READS_FILE = `${RESULTS_DIR}/reads.json`;
const REPORT_FILE = `${RESULTS_DIR}/report.md`;

/** A fingerprint of the prompt's exact wording and format. */
const fingerprint = createHash('sha256')
  .update(LABEL_READING_INSTRUCTIONS + JSON.stringify(LABEL_READ_SCHEMA))
  .digest('hex')
  .slice(0, 8);
if (!LABEL_PROMPT_VERSION.endsWith('-draft') && fingerprint !== LABEL_PROMPT_FINGERPRINT) {
  fail(
    `Prompt version ${LABEL_PROMPT_VERSION} is frozen, but its wording or format changed (fingerprint ${fingerprint}, not ${LABEL_PROMPT_FINGERPRINT}). Name the changed prompt as a new draft version in supabase/functions/_shared/label-reading.ts.`,
  );
}
/** The prompt's version and fingerprint, so reads from a draft that changed aren't mixed in. */
const PROMPT_ID = `${LABEL_PROMPT_VERSION} (${fingerprint})`;

const HAIKU = 'claude-haiku-5-5';
const SONNET = 'claude-sonnet-5-5';
const MODELS = [HAIKU, SONNET] as const;
const MODEL_NAMES: Record<string, string> = { [HAIKU]: 'Haiku 5.5', [SONNET]: 'Sonnet 5.5' };
/** US dollars per million tokens, from Anthropic's price list (Haiku's is for prompts up to 100K tokens). */
const PRICES: Record<string, { input: number; output: number }> = {
  [HAIKU]: { input: 0.1, output: 0.5 },
  [SONNET]: { input: 2, output: 10 },
};
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
type Effort = (typeof EFFORTS)[number];
const PARALLEL = 4;

const DIETS: { choice: DietChoice; name: string }[] = [
  { choice: { diet: 'vegetarian' }, name: 'Vegetarian' },
  { choice: { diet: 'vegan' }, name: 'Vegan' },
  { choice: { diet: 'jain', preset: 'standard' }, name: 'Jain (standard)' },
  { choice: { diet: 'jain', preset: 'strict' }, name: 'Jain (strict)' },
];
const VERDICT_NAMES: Record<Verdict, string> = {
  yes: 'Yes',
  cant_confirm: "Can't confirm",
  incomplete: 'Incomplete',
  no: 'No',
};

interface TestLabel {
  id: string;
  photo: string;
  product: string;
  text: string;
  contains: string[];
  mayContain: string[];
  certifications: string[];
}

interface Config {
  model: string;
  effort: Effort;
  /** The prompt's version and fingerprint, as in PROMPT_ID. */
  prompt: string;
}

/** A read as saved. Reads made with prompt version 1 also have the model's ingredient tree. */
type SavedLabelRead = LabelRead & { ingredients?: { name: string; parent: number | null }[] };

interface SavedRead extends Config {
  label: string;
  run: number;
  /** Null when the call failed or the answer was cut off or refused. */
  read: SavedLabelRead | null;
  error?: string;
  stopReason: string | null;
  /** The model that answered, as the API reports it. */
  servedBy: string | null;
  usage: { input: number; output: number; thinking: number; cacheWrite: number; cacheRead: number };
  costUsd: number;
  seconds: number;
}

interface ReadsFile {
  about: string;
  reads: SavedRead[];
}

// --- Options ---

const { values } = parseArgs({
  options: {
    model: { type: 'string', multiple: true },
    effort: { type: 'string', multiple: true },
    label: { type: 'string', multiple: true },
    runs: { type: 'string' },
    rescore: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
});
if (values.help) {
  console.log(
    'Usage: npm run label:test -- [--model <id>]... [--effort low|medium|high]... [--label <id>]... [--runs <n>] [--rescore]',
  );
  process.exit(0);
}

const labels = (
  JSON.parse(readFileSync(`${SET_DIR}/labels.json`, 'utf8')) as { labels: TestLabel[] }
).labels;
const saved = loadReads();

if (!values.rescore) {
  const models = values.model ?? [...MODELS];
  const efforts = (values.effort ?? ['medium']) as Effort[];
  const runs = Number(values.runs ?? 1);
  for (const model of models) {
    if (!PRICES[model]) fail(`No price for ${model}. Models: ${MODELS.join(', ')}`);
  }
  for (const effort of efforts) {
    if (!EFFORTS.includes(effort)) fail(`Effort is one of ${EFFORTS.join(', ')}.`);
  }
  if (!Number.isInteger(runs) || runs < 1 || runs > 10)
    fail('Give --runs as a number from 1 to 10.');
  const chosen = values.label ? labels.filter((l) => values.label!.includes(l.id)) : labels;
  if (chosen.length === 0) {
    fail(`No label with that id. Labels: ${labels.map((l) => l.id).join(', ')}`);
  }
  if (!process.env.ANTHROPIC_API_KEY) fail('Add ANTHROPIC_API_KEY to .env first.');

  const earlierDraft = (r: SavedRead) =>
    r.prompt !== PROMPT_ID && baseVersion(r.prompt) === baseVersion(PROMPT_ID);
  const older = saved.reads.filter(earlierDraft).length;
  if (older > 0) {
    console.log(`Dropping ${older} saved read(s) made with an earlier draft of this prompt.`);
  }
  saved.reads = saved.reads.filter((r) => !earlierDraft(r));

  const jobs = models.flatMap((model) =>
    efforts.flatMap((effort) =>
      Array.from({ length: runs }, (_, i) => i + 1).flatMap((run) =>
        chosen.map((label) => ({ label, config: { model, effort, prompt: PROMPT_ID }, run })),
      ),
    ),
  );
  console.log(`Reading ${jobs.length} time(s), with prompt ${PROMPT_ID}...`);
  const client = new Anthropic({ maxRetries: 4 });
  const fresh = await inParallel(jobs, PARALLEL, async ({ label, config, run }) => {
    const result = await readLabel(client, label, config, run);
    const status = result.read ? 'ok' : `FAILED: ${result.error}`;
    console.log(
      `${config.model} ${config.effort} run ${run} ${label.id}: ${status}, $${result.costUsd.toFixed(4)}, ${result.seconds.toFixed(1)} s`,
    );
    return result;
  });
  const key = (r: SavedRead) => `${r.prompt}|${r.model}|${r.effort}|${r.run}|${r.label}`;
  const replaced = new Set(fresh.map(key));
  saved.reads = [...saved.reads.filter((r) => !replaced.has(key(r))), ...fresh];
  mkdirSync(RESULTS_DIR, { recursive: true });
  writeFileSync(READS_FILE, `${JSON.stringify(saved, null, 2)}\n`);
  console.log(
    `Spent $${sum(fresh.map((r) => r.costUsd)).toFixed(4)}. Reads saved to ${READS_FILE}.`,
  );
}

if (saved.reads.length === 0) fail('No saved reads yet. Run without --rescore first.');
mkdirSync(RESULTS_DIR, { recursive: true });
writeFileSync(REPORT_FILE, report(labels, saved.reads));
console.log(`Report written to ${REPORT_FILE}.`);

// --- Reading ---

async function readLabel(
  client: Anthropic,
  label: TestLabel,
  config: Config,
  run: number,
): Promise<SavedRead> {
  const image = readFileSync(`${SET_DIR}/${label.photo}`).toString('base64');
  const result: SavedRead = {
    label: label.id,
    ...config,
    run,
    read: null,
    stopReason: null,
    servedBy: null,
    usage: { input: 0, output: 0, thinking: 0, cacheWrite: 0, cacheRead: 0 },
    costUsd: 0,
    seconds: 0,
  };
  const started = performance.now();
  try {
    const response = await client.messages.create({
      model: config.model,
      max_tokens: 16000,
      system: LABEL_READING_INSTRUCTIONS,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: image } },
            { type: 'text', text: 'Read the ingredient label in this photo.' },
          ],
        },
      ],
      output_config: {
        effort: config.effort,
        format: { type: 'json_schema', schema: LABEL_READ_SCHEMA },
      },
    });
    result.seconds = (performance.now() - started) / 1000;
    result.stopReason = response.stop_reason;
    result.servedBy = response.model;
    result.usage = {
      input: response.usage.input_tokens,
      output: response.usage.output_tokens,
      thinking: response.usage.output_tokens_details?.thinking_tokens ?? 0,
      cacheWrite: response.usage.cache_creation_input_tokens ?? 0,
      cacheRead: response.usage.cache_read_input_tokens ?? 0,
    };
    result.costUsd = cost(config.model, result.usage);
    if (response.stop_reason === 'refusal') {
      result.error = `refused (${response.stop_details?.category ?? 'no category'})`;
    } else if (response.stop_reason === 'max_tokens') {
      result.error = 'the answer was cut off at max_tokens';
    } else {
      const text = response.content.find((b) => b.type === 'text')?.text;
      if (!text) result.error = 'no text in the answer';
      else result.read = JSON.parse(text) as SavedLabelRead;
    }
  } catch (error) {
    result.seconds = (performance.now() - started) / 1000;
    result.error =
      error instanceof Anthropic.APIError
        ? `API error ${error.status ?? ''}: ${error.message}`
        : error instanceof SyntaxError
          ? `the answer wasn't valid JSON: ${error.message}`
          : String(error);
  }
  return result;
}

function cost(model: string, usage: SavedRead['usage']): number {
  const price = PRICES[model]!;
  return (
    (usage.input * price.input +
      usage.cacheWrite * price.input * 1.25 +
      usage.cacheRead * price.input * 0.1 +
      usage.output * price.output) /
    1_000_000
  );
}

async function inParallel<T, R>(
  items: T[],
  limit: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await work(items[i]!);
    }
  });
  await Promise.all(workers);
  return results;
}

/** The saved reads. Only a missing file counts as none: a broken one stops the run, so it isn't overwritten. */
function loadReads(): ReadsFile {
  let raw: string;
  try {
    raw = readFileSync(READS_FILE, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return {
      about:
        'Build plan step 2.1: what each model read from each label photo in data/label-test, with tokens, cost and time. Made by scripts/label-reading-test.ts.',
      reads: [],
    };
  }
  try {
    // A file saved with a byte-order mark still loads.
    return JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw) as ReadsFile;
  } catch (error) {
    fail(`${READS_FILE} isn't valid JSON (${(error as Error).message}). Fix or delete it first.`);
  }
}

// --- Scoring ---

interface PathScore {
  /** Every ingredient on the checked list, parents included, normalized; and how many the read had. */
  expected: number;
  matched: number;
  missed: string[];
  extra: string[];
  sameTree: boolean;
  allergensRight: boolean;
  verdicts: Verdict[];
}

interface Score {
  textSimilarity: number;
  textExact: boolean;
  textDiff: string[];
  /** The model's own allergen lists, compared with the checked ones. */
  containsRight: boolean;
  mayContainRight: boolean;
  treeProblems: number;
  fromText: PathScore;
  /** Null when the prompt didn't ask for a tree. */
  fromTree: PathScore | null;
}

interface Expected {
  parsed: ParsedLabel;
  verdicts: Verdict[];
}

function expectedOf(label: TestLabel): Expected {
  const parsed = parseLabel(label.text);
  return { parsed, verdicts: verdictsOf(parsed) };
}

function verdictsOf(parsed: ParsedLabel): Verdict[] {
  const matched = matchLabel(parsed);
  return DIETS.map((d) => judgeLabel(matched, d.choice).verdict);
}

function score(label: TestLabel, expected: Expected, read: SavedLabelRead): Score {
  const { tree, problems } = read.ingredients
    ? treeOf(read.ingredients)
    : { tree: null, problems: 0 };
  const treeAsText =
    tree &&
    serialize(tree) +
      '.' +
      (read.contains.length > 0 ? ` Contains: ${read.contains.join(', ')}.` : '') +
      (read.mayContain.length > 0 ? ` May contain: ${read.mayContain.join(', ')}.` : '');
  return {
    textSimilarity: similarity(normText(label.text), normText(read.text)),
    textExact: normText(label.text) === normText(read.text),
    textDiff: wordDiff(label.text, read.text),
    containsRight: sameSet(label.contains, read.contains),
    mayContainRight: sameSet(label.mayContain, read.mayContain),
    treeProblems: problems,
    fromText: comparePaths(expected, parseLabel(read.text)),
    fromTree: treeAsText === null ? null : comparePaths(expected, parseLabel(treeAsText)),
  };
}

/** The model's flat list, rebuilt as a tree. A parent that isn't an earlier entry is a problem. */
function treeOf(ingredients: NonNullable<SavedLabelRead['ingredients']>): {
  tree: ParsedIngredient[];
  problems: number;
} {
  const nodes: ParsedIngredient[] = ingredients.map((i) => ({
    text: i.name,
    children: [],
    childrenAreAlternatives: false,
  }));
  const tree: ParsedIngredient[] = [];
  let problems = 0;
  ingredients.forEach((item, i) => {
    const parent = item.parent;
    if (parent === null) tree.push(nodes[i]!);
    else if (parent >= 0 && parent < i) nodes[parent]!.children.push(nodes[i]!);
    else {
      problems++;
      tree.push(nodes[i]!);
    }
  });
  return { tree, problems };
}

/** Writes a tree back out as a list, so it goes through the same parser as the checked text. */
function serialize(items: ParsedIngredient[]): string {
  return items
    .map((i) => (i.children.length > 0 ? `${i.text} (${serialize(i.children)})` : i.text))
    .join(', ');
}

function comparePaths(expected: Expected, got: ParsedLabel): PathScore {
  const want = names(expected.parsed.ingredients);
  const have = names(got.ingredients);
  const missed = without(want, have);
  return {
    expected: want.length,
    matched: want.length - missed.length,
    missed,
    extra: without(have, want),
    sameTree: signature(expected.parsed.ingredients) === signature(got.ingredients),
    allergensRight:
      sameSet(expected.parsed.contains, got.contains) &&
      sameSet(expected.parsed.mayContain, got.mayContain),
    verdicts: verdictsOf(got),
  };
}

function names(items: ParsedIngredient[]): string[] {
  return items.flatMap((i) => [normName(i.text), ...names(i.children)]);
}

function signature(items: ParsedIngredient[]): string {
  return items
    .map((i) => normName(i.text) + (i.children.length > 0 ? `(${signature(i.children)})` : ''))
    .join(',');
}

/** What's in `a` and not in `b`, counting repeats. */
function without(a: string[], b: string[]): string[] {
  const left = new Map<string, number>();
  for (const x of b) left.set(x, (left.get(x) ?? 0) + 1);
  return a.filter((x) => {
    const n = left.get(x) ?? 0;
    if (n === 0) return true;
    left.set(x, n - 1);
    return false;
  });
}

function sameSet(a: string[], b: string[]): boolean {
  const norm = (xs: string[]) => [...new Set(xs.map(normName))].sort().join('|');
  return norm(a) === norm(b);
}

/** Case, accents, footnote and trademark marks, percentages and outer punctuation don't count. */
function normName(s: string): string {
  // The marks go first: NFKD would turn ™ into "TM".
  return s
    .replace(/[*†‡™®©]/g, '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\(?\s*\d+(?:[.,]\d+)?\s*%\s*\)?/g, '')
    .replace(/‘|’/g, "'")
    .replace(/\s+/g, ' ')
    .replace(/^[\s.,;:]+|[\s.,;:]+$/g, '');
}

/** For comparing transcriptions: only case and spacing don't count. */
function normText(s: string): string {
  return s.replace(/\s+/g, ' ').trim().toLowerCase();
}

/** 1 minus the edit distance over the longer length: 1 is identical. */
function similarity(a: string, b: string): number {
  if (a === b) return 1;
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        previous[j]! + 1,
        current[j - 1]! + 1,
        previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return 1 - previous[b.length]! / Math.max(a.length, b.length);
}

/** Where the read's words differ from the checked text's, ignoring case, one line per change. */
function wordDiff(printed: string, read: string): string[] {
  const a = printed.split(/\s+/).filter(Boolean);
  const b = read.split(/\s+/).filter(Boolean);
  const same = (x: string, y: string) => x.toLowerCase() === y.toLowerCase();
  // Longest common subsequence of words, then walk it to find the changes.
  const lcs = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i]![j] = same(a[i]!, b[j]!)
        ? lcs[i + 1]![j + 1]! + 1
        : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  const changes: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && same(a[i]!, b[j]!)) {
      i++;
      j++;
      continue;
    }
    const from = i;
    const to = j;
    while (
      (i < a.length || j < b.length) &&
      !(i < a.length && j < b.length && same(a[i]!, b[j]!))
    ) {
      if (j >= b.length || (i < a.length && lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) i++;
      else j++;
    }
    const printedWords = a.slice(from, i).join(' ');
    const readWords = b.slice(to, j).join(' ');
    const after = from > 0 ? ` (after "${a.slice(Math.max(0, from - 3), from).join(' ')}")` : '';
    if (!readWords) changes.push(`left out \`${printedWords}\`${after}`);
    else if (!printedWords) changes.push(`added \`${readWords}\`${after}`);
    else changes.push(`printed \`${printedWords}\`, read \`${readWords}\`${after}`);
  }
  return changes;
}

// --- What the app would do with a read ---

/** A read the app can't fully trust: it failed, found no list, or said part of it was unreadable. */
function inDoubt(saved: SavedRead | undefined): boolean {
  return !saved?.read || !saved.read.found || saved.read.unreadable.length > 0;
}

/**
 * The verdicts the app would show: from the read's text, through the parser, because that made
 * fewer mistakes than the model's tree. A read in doubt is never better than Incomplete, so the
 * app asks for a clearer photo instead of guessing.
 */
function shownVerdicts(cell: Cell | undefined): Verdict[] {
  if (!cell?.score) return DIETS.map(() => 'incomplete');
  const verdicts = cell.score.fromText.verdicts;
  return inDoubt(cell.read) ? verdicts.map((v) => worstVerdict([v, 'incomplete'])) : verdicts;
}

interface VerdictTally {
  same: number;
  total: number;
  kinder: number;
  wronglyYes: number;
}

/** Compares verdicts with the checked list's. With `incompleteIsntKinder`, Incomplete never counts as kinder. */
function tally(pairs: { want: Verdict[]; got: Verdict[] }[], incompleteIsntKinder = false) {
  const t: VerdictTally = { same: 0, total: 0, kinder: 0, wronglyYes: 0 };
  for (const { want, got } of pairs) {
    got.forEach((v, d) => {
      t.total++;
      if (v === want[d]) t.same++;
      else if (
        VERDICTS.indexOf(v) < VERDICTS.indexOf(want[d]!) &&
        !(incompleteIsntKinder && v === 'incomplete')
      ) {
        t.kinder++;
        if (v === 'yes') t.wronglyYes++;
      }
    });
  }
  return t;
}

// --- The report ---

interface Cell {
  label: TestLabel;
  read: SavedRead;
  score: Score | null;
}

interface Column {
  config: Config;
  /** Every read, label by label, run by run. */
  cells: Cell[];
}

function report(labels: TestLabel[], reads: SavedRead[]): string {
  const expected = new Map(labels.map((l) => [l.id, expectedOf(l)]));
  const columns: Column[] = uniqueConfigs(reads).map((config) => ({
    config,
    cells: reads
      .filter(
        (r) => r.prompt === config.prompt && r.model === config.model && r.effort === config.effort,
      )
      .sort((a, b) => a.run - b.run)
      .flatMap((read) => {
        const label = labels.find((l) => l.id === read.label);
        if (!label) return [];
        return [
          {
            label,
            read,
            score: read.read ? score(label, expected.get(label.id)!, read.read) : null,
          },
        ];
      }),
  }));
  const want = (c: Cell) => expected.get(c.label.id)!.verdicts;
  const scored = (col: Column) => col.cells.filter((c) => c.score) as (Cell & { score: Score })[];
  const runsOf = (col: Column) => Math.max(...col.cells.map((c) => c.read.run));
  const prompts = [...new Set(columns.map((c) => c.config.prompt))].join(', ');

  const out: string[] = [];
  out.push('# Label-reading test');
  out.push('');
  out.push(
    `Build plan steps 2.1 and 2.2. Each photo in \`data/label-test\` was sent to each model with the label-reading prompt from \`supabase/functions/_shared/label-reading.ts\` (versions, with their fingerprints: ${prompts}; earlier versions are in that file's history), and each read was compared with the list you checked. Made by \`scripts/label-reading-test.ts\`; the reads themselves are in \`reads.json\`.`,
  );
  out.push('');
  out.push(
    `${labels.length} labels. Effort is the model's thinking setting. ${columns.map((c) => `${configName(c.config)}: ${runsOf(c)} run${runsOf(c) === 1 ? '' : 's'}`).join('; ')}.`,
  );
  out.push('');

  // Summary.
  const rows: string[][] = [];
  const row = (title: string, f: (col: Column) => string) => rows.push([title, ...columns.map(f)]);
  const heading = (title: string) => rows.push([`**${title}**`, ...columns.map(() => '')]);
  row('Reads that worked', (col) => `${scored(col).length} of ${col.cells.length}`);
  row(
    'Reads that said part of the list was unreadable',
    (col) => `${scored(col).filter((c) => c.read.read!.unreadable.length > 0).length}`,
  );
  heading('Transcription');
  row(
    'Text right, ignoring case and spacing',
    (col) => `${scored(col).filter((c) => c.score.textExact).length} of ${scored(col).length}`,
  );
  row('Text similarity, average', (col) =>
    pct(average(scored(col).map((c) => c.score.textSimilarity)), 1),
  );
  row('Text similarity, worst read', (col) =>
    pct(Math.min(...scored(col).map((c) => c.score.textSimilarity)), 1),
  );
  for (const [path, title] of [
    ['fromText', 'From the text (through our parser)'],
    ['fromTree', "From the model's tree"],
  ] as const) {
    heading(title);
    const withPath = (col: Column) =>
      scored(col).flatMap((c) => {
        const p = c.score[path];
        return p ? [{ cell: c, p }] : [];
      });
    // A dash where the prompt didn't ask for a tree.
    const pathRow = (name: string, f: (ps: { cell: Cell; p: PathScore }[]) => string) =>
      row(name, (col) => {
        const ps = withPath(col);
        return ps.length === 0 ? '–' : f(ps);
      });
    pathRow(
      'Ingredients read right',
      (ps) => `${sum(ps.map((x) => x.p.matched))} of ${sum(ps.map((x) => x.p.expected))}`,
    );
    pathRow('Extra ingredients', (ps) => `${sum(ps.map((x) => x.p.extra.length))}`);
    pathRow(
      'Reads with the same tree',
      (ps) => `${ps.filter((x) => x.p.sameTree).length} of ${ps.length}`,
    );
    pathRow(
      'Reads with the allergen statements right',
      (ps) => `${ps.filter((x) => x.p.allergensRight).length} of ${ps.length}`,
    );
    const verdicts = (ps: { cell: Cell; p: PathScore }[]) =>
      tally(ps.map((x) => ({ want: want(x.cell), got: x.p.verdicts })));
    pathRow('Verdicts the same as the checked list', (ps) => {
      const t = verdicts(ps);
      return `${t.same} of ${t.total}`;
    });
    pathRow('Verdicts kinder than the checked list', (ps) => kinderCell(verdicts(ps)));
  }
  heading('Cost and time');
  const spent = (col: Column) => col.cells.map((c) => c.read);
  row('Cost per read, average', (col) => usd(average(spent(col).map((r) => r.costUsd))));
  row('Cost per read, most', (col) => usd(Math.max(...spent(col).map((r) => r.costUsd))));
  row('Cost per 1,000 labels', (col) => usd(average(spent(col).map((r) => r.costUsd)) * 1000, 2));
  row('Tokens in / out (thinking), average', (col) => {
    const r = spent(col);
    return `${round(average(r.map((x) => x.usage.input)))} / ${round(average(r.map((x) => x.usage.output)))} (${round(average(r.map((x) => x.usage.thinking)))})`;
  });
  row('Seconds per read, average', (col) => average(spent(col).map((r) => r.seconds)).toFixed(1));
  row('Spent on these reads', (col) => usd(sum(spent(col).map((r) => r.costUsd))));
  out.push('## Summary');
  out.push('');
  out.push(...table(['', ...columns.map((c) => configName(c.config))], rows));
  out.push('');
  out.push(
    '- **Text similarity** is 100% minus the share of characters that would have to change.',
  );
  out.push(
    '- **Ingredients read right** counts every ingredient on the checked list, sub-ingredients and section headers included, found in the read. Case, accents, footnote marks and percentages are ignored.',
  );
  out.push(
    "- **Verdicts** are the engine's, for vegetarian, vegan, Jain (standard) and Jain (strict) with their default settings: 4 per read. **Kinder** means the read's verdict is better than the checked list's (say, Can't confirm where it should be No). Those are the mistakes that matter most.",
  );
  out.push(
    "- **The model's tree** is written back out as a list and put through the same parser, so both paths are compared the same way. Prompt version 1 asked for one; a dash means the prompt didn't.",
  );
  out.push(
    '- **Cost** uses the list prices: Haiku 5.5 $0.10 in and $0.50 out per million tokens, Sonnet 5.5 $2 and $10. Thinking is billed as output.',
  );
  out.push('');

  out.push(...shopperView(columns, want));

  // Label by label.
  out.push('## Label by label');
  for (const label of labels) {
    out.push('');
    out.push(`### ${label.id}: ${label.product}`);
    out.push('');
    const checked = expected.get(label.id)!.verdicts;
    out.push(
      `Checked verdicts: ${DIETS.map((d, i) => `${d.name} ${VERDICT_NAMES[checked[i]!]}`).join(', ')}.`,
    );
    out.push('');
    const mine = columns.map((col) => col.cells.filter((c) => c.label.id === label.id));
    const perRun = (f: (c: Cell) => string) =>
      mine.map((cells) => (cells.length === 0 ? 'not run' : cells.map(f).join(' / ')));
    const ok = (f: (c: Cell & { score: Score }) => string) => (c: Cell) =>
      c.score ? f(c as Cell & { score: Score }) : `failed: ${c.read.error}`;
    const labelRows: string[][] = [
      ['Text similarity', ...perRun(ok((c) => pct(c.score.textSimilarity, 1)))],
      [
        'Ingredients right, from the text',
        ...perRun(ok((c) => `${c.score.fromText.matched} of ${c.score.fromText.expected}`)),
      ],
      [
        "Ingredients right, from the model's tree",
        ...perRun(
          ok((c) =>
            c.score.fromTree ? `${c.score.fromTree.matched} of ${c.score.fromTree.expected}` : '–',
          ),
        ),
      ],
      [
        'Contains / May contain',
        ...perRun(
          ok(
            (c) =>
              `${c.score.containsRight ? 'right' : '**wrong**'}, ${c.score.mayContainRight ? 'right' : '**wrong**'}`,
          ),
        ),
      ],
      [
        'Verdicts, from the text',
        ...perRun(ok((c) => verdictCell(checked, c.score.fromText.verdicts))),
      ],
      [
        "Verdicts, from the model's tree",
        ...perRun(
          ok((c) => (c.score.fromTree ? verdictCell(checked, c.score.fromTree.verdicts) : '–')),
        ),
      ],
      [
        'Said part was unreadable',
        ...perRun(ok((c) => (c.read.read!.unreadable.length > 0 ? 'yes' : 'no'))),
      ],
      ['Cost', ...perRun((c) => usd(c.read.costUsd))],
      ['Seconds', ...perRun((c) => c.read.seconds.toFixed(1))],
    ];
    if (columns.some((col) => runsOf(col) > 1)) {
      out.push('Where a setup was run more than once, its runs are separated by /.');
      out.push('');
    }
    out.push(...table(['', ...columns.map((c) => configName(c.config))], labelRows));
    columns.forEach((col, i) => {
      for (const cell of mine[i]!) {
        if (!cell.score) continue;
        const notes = differences(cell, cell.score);
        if (notes.length === 0) continue;
        out.push('');
        out.push(`${configName(col.config)}${runsOf(col) > 1 ? `, run ${cell.read.run}` : ''}:`);
        out.push('');
        for (const note of notes) out.push(`- ${note}`);
      }
    });
  }

  // Certifications, side by side; not scored, because the marks are described in free words.
  out.push('');
  out.push('## Certifications');
  out.push('');
  out.push(
    "Not scored: the marks are described in free words, and some on your list are on the front of the package, outside the photo. Each setup's first run is shown.",
  );
  for (const label of labels) {
    out.push('');
    out.push(`**${label.id}.** Checked: ${list(label.certifications)}`);
    out.push('');
    for (const col of columns) {
      const read = col.cells.find((c) => c.label.id === label.id && c.read.read)?.read.read;
      if (read) out.push(`- ${configName(col.config)}: ${list(read.certifications)}`);
    }
  }
  out.push('');
  return out.join('\n');
}

/** Each setup on its own, and Haiku with a Sonnet fallback for the reads it's in doubt about. */
function shopperView(columns: Column[], want: (c: Cell) => Verdict[]): string[] {
  type Outcome = { final: Cell; used: Cell[] };
  const setups: { name: string; fallback: boolean; outcomes: Outcome[] }[] = columns.map((col) => ({
    name: `${configName(col.config)}, alone`,
    fallback: false,
    outcomes: col.cells.map((c) => ({ final: c, used: [c] })),
  }));
  for (const h of columns.filter((c) => c.config.model === HAIKU)) {
    const sonnets = columns.filter(
      (c) => c.config.model === SONNET && c.config.prompt === h.config.prompt,
    );
    for (const s of sonnets) {
      setups.push({
        name: `${configName(h.config)}, then ${MODEL_NAMES[s.config.model]}, ${s.config.effort}, when in doubt`,
        fallback: true,
        outcomes: h.cells.map((first) => {
          if (!inDoubt(first.read)) return { final: first, used: [first] };
          // The Sonnet read of the same label, from the matching run where there is one.
          const options = s.cells.filter((c) => c.label.id === first.label.id);
          const second = options.find((c) => c.read.run === first.read.run) ?? options[0];
          return second
            ? { final: second, used: [first, second] }
            : { final: first, used: [first] };
        }),
      });
    }
  }

  const rows = setups.map((setup) => {
    const n = setup.outcomes.length;
    const t = tally(
      setup.outcomes.map((o) => ({ want: want(o.final), got: shownVerdicts(o.final) })),
      true,
    );
    const used = setup.outcomes.flatMap((o) => o.used.map((c) => c.read));
    return [
      setup.name,
      setup.fallback ? `${setup.outcomes.filter((o) => o.used.length > 1).length} of ${n}` : '',
      `${setup.outcomes.filter((o) => inDoubt(o.final.read)).length} of ${n}`,
      `${t.same} of ${t.total}`,
      kinderCell(t),
      usd((sum(used.map((r) => r.costUsd)) / n) * 1000, 2),
      (sum(used.map((r) => r.seconds)) / n).toFixed(1),
    ];
  });

  return [
    '## What the shopper would see',
    '',
    "Each setup as the app would run it. A read that failed, found no list, or said part of the list was unreadable is **in doubt**: its verdicts are never better than Incomplete, and the app asks for a clearer photo. With a fallback, Haiku reads first and only the reads it's in doubt about go to Sonnet. Verdicts come from the read's text through our parser. **Kinder** counts verdicts better than the checked list's, except Incomplete, which asks for a clearer photo rather than telling the shopper anything.",
    '',
    ...table(
      [
        'Setup',
        'Sent to Sonnet',
        'Ask for a clearer photo',
        'Verdicts the same',
        'Verdicts kinder',
        'Cost per 1,000 labels',
        'Seconds per label',
      ],
      rows,
    ),
    '',
    "The app will also compare each read with the phone's own OCR text (step 3.6), which this test can't, so it may send a few more reads on.",
    '',
  ];
}

function differences(cell: Cell, score: Score): string[] {
  const notes: string[] = [];
  const read = cell.read.read!;
  for (const change of score.textDiff) notes.push(`Text: ${change}`);
  if (score.fromText.missed.length > 0) {
    notes.push(`Missed, from the text: ${score.fromText.missed.join('; ')}`);
  }
  if (score.fromText.extra.length > 0) {
    notes.push(`Extra, from the text: ${score.fromText.extra.join('; ')}`);
  }
  const tree = score.fromTree;
  if (tree && tree.missed.length > 0) {
    notes.push(`Missed, from the tree: ${tree.missed.join('; ')}`);
  }
  if (tree && tree.extra.length > 0) {
    notes.push(`Extra, from the tree: ${tree.extra.join('; ')}`);
  }
  if (tree && !tree.sameTree && tree.missed.length + tree.extra.length === 0) {
    notes.push("The model's tree nests some ingredients differently.");
  }
  if (score.treeProblems > 0) {
    notes.push(`${score.treeProblems} tree entries pointed at a parent that isn't before them.`);
  }
  if (!score.containsRight) {
    notes.push(`Contains: read ${list(read.contains)}, checked ${list(cell.label.contains)}`);
  }
  if (!score.mayContainRight) {
    notes.push(
      `May contain: read ${list(read.mayContain)}, checked ${list(cell.label.mayContain)}`,
    );
  }
  if (read.unreadable.length > 0) {
    notes.push(`The model said it couldn't read: ${read.unreadable.join('; ')}`);
  }
  if (!read.found) notes.push("The model said there's no ingredient list in the photo.");
  if (cell.read.servedBy && cell.read.servedBy !== cell.read.model) {
    notes.push(`Answered by ${cell.read.servedBy}.`);
  }
  return notes;
}

function verdictCell(want: Verdict[], got: Verdict[]): string {
  const wrong = got.flatMap((v, i) =>
    v === want[i]
      ? []
      : [
          `${VERDICTS.indexOf(v) < VERDICTS.indexOf(want[i]!) ? '**kinder:** ' : ''}${DIETS[i]!.name} ${VERDICT_NAMES[v]}`,
        ],
  );
  return wrong.length === 0 ? 'all 4 the same' : wrong.join('; ');
}

function kinderCell(t: VerdictTally): string {
  return t.kinder === 0 ? '0' : `**${t.kinder}** (${t.wronglyYes} wrongly Yes)`;
}

/** Each setup in the reads, by prompt version, then model, then effort. */
function uniqueConfigs(reads: SavedRead[]): Config[] {
  const seen = new Map<string, Config>();
  for (const r of reads) {
    seen.set(`${r.prompt}|${r.model}|${r.effort}`, {
      model: r.model,
      effort: r.effort,
      prompt: r.prompt,
    });
  }
  const order = (c: Config) =>
    MODELS.indexOf(c.model as (typeof MODELS)[number]) * 10 + EFFORTS.indexOf(c.effort);
  return [...seen.values()].sort(
    (a, b) => a.prompt.localeCompare(b.prompt, 'en', { numeric: true }) || order(a) - order(b),
  );
}

function configName(c: Config): string {
  return `${MODEL_NAMES[c.model] ?? c.model}, ${c.effort}, prompt ${baseVersion(c.prompt, true)}`;
}

/** "2-draft (1a2b3c4d)" is version 2; with `keepDraft`, "2-draft". */
function baseVersion(prompt: string, keepDraft = false): string {
  const version = prompt.split(' ')[0]!;
  return keepDraft ? version : version.replace(/-draft$/, '');
}

function table(header: string[], rows: string[][]): string[] {
  const line = (cells: string[]) => `| ${cells.map((c) => c.replace(/\|/g, '\\|')).join(' | ')} |`;
  return [line(header), line(header.map(() => '---')), ...rows.map(line)];
}

function list(xs: string[]): string {
  return xs.length === 0 ? 'none' : xs.join('; ');
}

function sum(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0);
}

function average(xs: number[]): number {
  return xs.length === 0 ? 0 : sum(xs) / xs.length;
}

function round(x: number): string {
  return Math.round(x).toLocaleString('en-US');
}

function pct(x: number, digits = 0): string {
  return `${(x * 100).toFixed(digits)}%`;
}

function usd(x: number, digits = 4): string {
  return `$${x.toFixed(digits)}`;
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
