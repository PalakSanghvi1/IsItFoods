// The pre-check's test (build plan step 5.3). Runs the suggestions in data/pre-check-test through
// the pre-check itself (supabase/functions/_shared/pre-check.ts) with Claude's real answers and an
// in-memory database, and compares what it makes of each with what it should: what the evidence
// is, the facts read from it, whether it supports the claim, and the rules suggested. A rule the
// case doesn't expect is the costly mistake, so the report counts those separately.
//
// Usage:
//   npm run precheck:test                                as shipped: Haiku, then Sonnet if needed
//   npm run precheck:test -- --model claude-sonnet-5-5   one model alone
//   npm run precheck:test -- --case whey-email --runs 3
//
// It needs ANTHROPIC_API_KEY in .env. A run of every case costs about 1 cent with Haiku, and about
// 18 with Sonnet alone. The report goes to data/pre-check-test/results/<model>.md.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import Anthropic from '@anthropic-ai/sdk';
import {
  buildRelease,
  knowledgeBase,
  labelFingerprint,
  labelPlaces,
  matchLabel,
  parseLabel,
} from '@isitfoods/engine';
import { readEvidence } from '../supabase/functions/_shared/claude-evidence-reader.ts';
import { HAIKU, SONNET } from '../supabase/functions/_shared/claude-label-reader.ts';
import {
  EVIDENCE_PROMPT_FINGERPRINT,
  EVIDENCE_PROMPT_VERSION,
  EVIDENCE_READ_SCHEMA,
  EVIDENCE_READING_INSTRUCTIONS,
} from '../supabase/functions/_shared/evidence-reading.ts';
import { runPreCheck, type PreCheck } from '../supabase/functions/_shared/pre-check.ts';

const DIR = 'data/pre-check-test';
const BARCODE = '00012345678905';

interface Case {
  id: string;
  what: string;
  photo?: string;
  link?: string;
  note?: string;
  product: string;
  list: string;
  claim: { ingredient: string | null; comesFrom: string | null; scope: string };
  expect: {
    kind?: string;
    date?: string;
    covers?: string[];
    facts?: Record<string, string[]>;
    says?: Record<string, string[]>;
    foundIn?: string[];
    support?: string;
    title?: string;
    rules?: string[];
    linkRead?: boolean;
    instructions?: boolean;
  };
}

const fingerprint = createHash('sha256')
  .update(EVIDENCE_READING_INSTRUCTIONS + JSON.stringify(EVIDENCE_READ_SCHEMA))
  .digest('hex')
  .slice(0, 8);
if (!EVIDENCE_PROMPT_VERSION.endsWith('-draft') && fingerprint !== EVIDENCE_PROMPT_FINGERPRINT) {
  console.error(
    `Prompt version ${EVIDENCE_PROMPT_VERSION} is frozen, but its wording or format changed (fingerprint ${fingerprint}, not ${EVIDENCE_PROMPT_FINGERPRINT}). Name the changed prompt as a new draft version in supabase/functions/_shared/evidence-reading.ts.`,
  );
  process.exit(1);
}

const { values } = parseArgs({
  options: {
    model: { type: 'string' },
    case: { type: 'string', multiple: true },
    runs: { type: 'string', default: '1' },
  },
});
const only = values.model;
if (only !== undefined && only !== HAIKU && only !== SONNET) {
  console.error(`Pick ${HAIKU} or ${SONNET}.`);
  process.exit(1);
}
const { cases, lists } = JSON.parse(readFileSync(`${DIR}/cases.json`, 'utf8')) as {
  cases: Case[];
  lists: Record<string, string>;
};
const picked = cases.filter((c) => !values.case || values.case.includes(c.id));
const client = new Anthropic();
const release = buildRelease(knowledgeBase, []);

let cost = 0;
let wrongRules = 0;
let right = 0;
let total = 0;
const lines: string[] = [];

for (const c of picked) {
  for (let run = 1; run <= Number(values.runs); run++) {
    const result = await check(c);
    const problems = compare(c, result);
    total++;
    if (problems.length === 0) right++;
    const spent = (result.check?.attempts ?? []).reduce((sum, a) => sum + a.costUsd, 0);
    cost += spent;
    console.log(`${problems.length === 0 ? 'ok    ' : 'DIFFER'} ${c.id}`);
    for (const p of problems) console.log(`       ${p}`);
    lines.push(`## ${c.id}${Number(values.runs) > 1 ? `, run ${run}` : ''}`, '', c.what, '');
    lines.push(
      problems.length === 0 ? 'As expected.' : problems.map((p) => `- ${p}`).join('\n'),
      '',
    );
    lines.push(...show(result), '');
  }
}

const summary = `${right} of ${total} as expected, ${wrongRules} rules suggested that shouldn't be. Cost $${cost.toFixed(3)}. Prompt ${EVIDENCE_PROMPT_VERSION} (${fingerprint}), ${only ?? 'Haiku, then Sonnet'}.`;
console.log(`\n${summary}`);
if (!values.case) {
  mkdirSync(`${DIR}/results`, { recursive: true });
  writeFileSync(
    `${DIR}/results/${only ?? 'as-shipped'}.md`,
    `# Pre-check test\n\n${summary}\n\n${lines.join('\n').trimEnd()}\n`,
  );
}

interface Result {
  check: PreCheck | null;
  error: string | null;
}

async function check(c: Case): Promise<Result> {
  const text = lists[c.list]!;
  const list = {
    text,
    source: 'usda',
    source_date: '2026-10-22',
    fingerprint: labelFingerprint(text),
  };
  let result: Result = { check: null, error: 'nothing stored' };
  await runPreCheck(c.id, {
    ready: true,
    claim: async () => ({
      submission_id: c.id,
      attempt: 1,
      ingredient_id: c.claim.ingredient,
      comes_from: c.claim.comesFrom === null ? null : [c.claim.comesFrom],
      requested_scope: c.claim.scope,
      label_fingerprint: list.fingerprint,
      evidence: { file_path: c.photo ?? null, link: c.link ?? null, note: c.note ?? null },
      lookup: {
        barcode: BARCODE,
        product: {
          name: c.product,
          brand: '[Brand]',
          brand_id: null,
          product_line_id: null,
          manufacturer_id: null,
        },
        ingredients: list,
      },
    }),
    loadRelease: async () => release,
    loadRules: async () => [],
    loadPhoto: async (path) => ({
      data: readFileSync(`${DIR}/photos/${path}`).toString('base64'),
      mediaType: 'image/png',
    }),
    read: async (model, request, photo) => {
      const picked = only ?? model;
      // One model alone: no second try when its answer doesn't hold up.
      if (only && model === SONNET) {
        return {
          model: picked,
          effort: 'medium',
          error: 'not tried again',
          linkRead: false,
          pageText: null,
          servedBy: null,
          usage: { input: 0, output: 0, thinking: 0, cacheWrite: 0, cacheRead: 0 },
          costUsd: 0,
          seconds: 0,
        };
      }
      return readEvidence(client, picked, request, photo, knowledgeBase);
    },
    store: async (_id, _attempt, check, error) => {
      result = { check, error };
      return true;
    },
    now: () => new Date(),
  });
  return result;
}

/** How the result differs from what the case expects. */
function compare(c: Case, { check, error }: Result): string[] {
  if (!check?.reading) return [error ?? 'nothing was read'];
  const { reading, review, checkedWith } = check;
  const problems: string[] = [];
  const same = (what: string, got: unknown, wanted: unknown) => {
    if (wanted !== undefined && JSON.stringify(got) !== JSON.stringify(wanted)) {
      problems.push(`${what}: ${JSON.stringify(got)}, not ${JSON.stringify(wanted)}`);
    }
  };
  const label = matchLabel(parseLabel(lists[c.list]!), knowledgeBase);
  const places = labelPlaces(label, knowledgeBase);
  // Two quotes for one place are one fact.
  const factsRead = new Map<string, string[]>();
  const saysRead = new Map<string, string[]>();
  for (const f of reading.facts) {
    const path = places
      .find((p) => p.number === f.place)!
      .path.join(' > ')
      .toLowerCase();
    saysRead.set(path, [...new Set([...(saysRead.get(path) ?? []), f.says ?? ''])]);
    // What's ruled out isn't a source.
    if (f.says === 'rules_out') continue;
    factsRead.set(path, [...new Set([...(factsRead.get(path) ?? []), ...f.sources])]);
  }
  const sorted = (entries: [string, string[]][]) =>
    entries.sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, [...v].sort()]);

  same('kind', reading.source.kind, c.expect.kind);
  same('date', reading.source.date, c.expect.date);
  if (c.expect.covers && !c.expect.covers.includes(reading.products.covers)) {
    problems.push(`covers: ${reading.products.covers}, not ${c.expect.covers.join(' or ')}`);
  }
  if (c.expect.facts) same('facts', sorted([...factsRead]), sorted(Object.entries(c.expect.facts)));
  if (c.expect.says) same('says', sorted([...saysRead]), sorted(Object.entries(c.expect.says)));
  if (c.expect.foundIn) {
    same('found in', [...new Set(reading.facts.map((f) => f.foundIn))], c.expect.foundIn);
  }
  same('support', review.support, c.expect.support);
  same('title', review.title, c.expect.title);
  same('link read', checkedWith.linkRead, c.expect.linkRead);
  same('instructions', reading.instructions !== '', c.expect.instructions);
  const rules = review.rules.map(
    ({ rule }) =>
      `${rule.ingredient}${rule.within ? ` in ${rule.within}` : ''}: ${rule.comesFrom.join(', ')}`,
  );
  same('rules', rules, c.expect.rules);
  if (c.expect.rules) wrongRules += rules.filter((r) => !c.expect.rules!.includes(r)).length;
  return problems;
}

/** The pre-check as the reviewer would see it. */
function show({ check, error }: Result): string[] {
  if (!check) return [`Not checked: ${error}`];
  const { reading, review } = check;
  return [
    `> ${reading?.summary ?? 'No evidence.'}`,
    '',
    ...review.checks.map((x) => `- ${x.status === 'ok' ? '✓' : '⚠'} ${x.text}`),
    '',
    `**${review.title}**${review.action ? ` (${review.action})` : ''}`,
    ...review.rules.flatMap((r) => [
      '',
      ...r.rows.map((row) => `- ${row.label}: ${row.value}`),
      `- Says: “${r.quote}”`,
      `- Direction: ${r.direction}`,
    ]),
    '',
    `Read by ${check.attempts.map((a) => `${a.model}${a.error ? ` (${a.error})` : ''}, ${a.seconds.toFixed(1)} s, $${a.costUsd.toFixed(4)}`).join('; ')}.`,
  ];
}
