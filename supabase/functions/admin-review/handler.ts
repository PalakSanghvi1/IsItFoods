/**
 * The admin app's function (build plan step 5.4): the owner's actions that need the rules engine or
 * Claude. The others are database functions the page calls with the owner's own session.
 *
 * The request is JSON, with the owner's session:
 * - { action: 'approve', submission_id, request_id, rules, evidence, confirmed, opened, key, note }
 * - { action: 'add_rule', barcode, request_id, rules, evidence, confirmed, opened, key, note }: rules
 *   for a product without a suggestion, on the owner's own evidence
 * - { action: 'recheck_rule', rule_id, barcode, request_id, evidence, confirmed, opened, key, note }
 * - { action: 'publish_rules', request_id, based_on, version }: sends phones the rules that are active
 *   now, on the ingredient database they have
 * - { action: 'check_again', submission_id }: runs the suggestion's AI pre-check again (step 5.3)
 *
 * Approving makes a rule live, so nothing the page says is taken on trust. The function reads the
 * suggestion, the product's current list, the active rules and the published ingredient database
 * itself, and has the engine check the rules (checkApproval). `key` is what the owner was looking at
 * (approvalKey) and `confirmed` the statements they ticked, and both must be exactly what the engine
 * says now. The database then checks, in the same transaction that writes the rule, that none of it
 * has changed since (approve_submission, add_rule and recheck_rule).
 *
 * Who is asking is checked twice, with Supabase Auth (the session is still good) and with the
 * database's is_admin() as the caller, before anything is read. The database functions it calls
 * check the reviewer again.
 *
 * Everything that reaches the network comes in through `deps`, so this file runs in Node for the
 * unit tests and in Deno on Supabase (index.ts).
 */
import {
  approvalKey,
  checkApproval,
  type ApprovalContext,
  type ApprovalEvidence,
  type ApprovalRule,
  type ShopperEvidence,
} from '../../../packages/engine/src/review/approval.ts';
import { matchLabel } from '../../../packages/engine/src/matcher/match-label.ts';
import { parseLabel } from '../../../packages/engine/src/parser/parse-label.ts';
import { labelPlaces } from '../../../packages/engine/src/review/places.ts';
import {
  buildRelease,
  readRelease,
  RELEASE_FORMAT,
  type KnowledgeBaseRelease,
} from '../../../packages/engine/src/release/release.ts';
import {
  EVIDENCE_KINDS,
  rulesForProduct,
  type EvidenceKind,
  type Product,
  type SourceRule,
} from '../../../packages/engine/src/rules/rules.ts';
import { ingredientsOf, type ClaimedSubmission } from '../_shared/pre-check.ts';
import type { QuotaResult, RpcResult } from '../_shared/supabase-rest.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BARCODE = /^\d{14}$/;
const DATA_ID = /^[a-z0-9_]{1,64}$/;
const VERSION = /^[0-9a-f]{16}$/;
const MAX_BODY = 100_000;
const MAX_NOTE = 2000;
const FAILED = 'That didn’t work. Try again in a moment.';
const OTHER_REQUEST = 'That request was for something else.';
const CHANGED = 'Something has changed since you opened this. Look at it again.';

/**
 * Where the page may run: the owner's own machine, or their Codespace, on the page's port. It only
 * decides which pages a browser lets read the answer: every request needs the owner's session.
 */
const ORIGIN =
  /^(?:https?:\/\/(?:localhost|127\.0\.0\.1):5190|https:\/\/[a-z0-9-]+-5190\.app\.github\.dev)$/;

/** lookup_product's answer. */
export type Lookup = ClaimedSubmission['lookup'];

/** A suggestion, as far as approving it goes. */
export interface SubmissionFacts {
  barcode: string | null;
  label_fingerprint: string | null;
  evidence_id: string | null;
  evidence: { file_path: string | null; link: string | null; note: string | null } | null;
  lookup: Lookup;
}

/** An action in the log, by the page's request id. */
export interface DoneRequest {
  action: string;
  submission_id: string | null;
  rule_id: string | null;
  rule_ids: string[];
}

export interface Deps {
  /** The signed-in caller's id, checked with Supabase Auth, or null. */
  verifyCaller(req: Request): Promise<string | null>;
  /** Whether the caller is the owner: is_admin(), as them. */
  isAdmin(req: Request): Promise<boolean>;
  loadSubmission(id: string): Promise<SubmissionFacts | null>;
  /** lookup_product. */
  loadProduct(barcode: string): Promise<Lookup>;
  /** An active rule, or null. */
  loadRule(id: string): Promise<SourceRule | null>;
  /** The newest published release of the ingredient database. */
  loadRelease(): Promise<KnowledgeBaseRelease>;
  /** Every active rule for these ingredients, by id. */
  loadRules(ingredients: string[]): Promise<SourceRule[]>;
  /** rules_state: one value for those rules, that changes when any of them does. */
  rulesState(ingredients: string[]): Promise<string>;
  /** Every active rule there is. */
  loadActiveRules(): Promise<SourceRule[]>;
  /** approve_submission, add_rule, recheck_rule and publish_rules, with the service role. */
  approve(args: Record<string, unknown>): Promise<RpcResult>;
  addRule(args: Record<string, unknown>): Promise<RpcResult>;
  recheckRule(args: Record<string, unknown>): Promise<RpcResult>;
  publishRules(args: Record<string, unknown>): Promise<RpcResult>;
  /** What this request already did, when it's sent again after a lost answer. */
  findDone(requestId: string): Promise<DoneRequest | null>;
  /**
   * Uses one of the owner's repeat checks (use_ai_quota) and reserves it from the daily AI budget
   * across all shoppers, or the refusal to return as it is.
   */
  useQuota(req: Request): Promise<QuotaResult>;
  /** Records what a run reserved from the daily AI budget cost (settle_ai_spend). Never throws. */
  settleQuota(spendId: string, costUsd: number): Promise<void>;
  /**
   * The pre-check, run again with the run reserved from the daily budget, which it settles at what
   * it cost. Null when there's no Claude API key.
   */
  checkAgain: ((submissionId: string, reviewer: string, spendId: string) => Promise<string>) | null;
  now(): Date;
}

export async function handleAdminReview(req: Request, deps: Deps): Promise<Response> {
  const cors = corsHeaders(req);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  const answer = await handle(req, deps);
  for (const [name, value] of Object.entries(cors)) answer.headers.set(name, value);
  return answer;
}

function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('Origin');
  return {
    Vary: 'Origin',
    ...(origin !== null &&
      ORIGIN.test(origin) && {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
      }),
  };
}

async function handle(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== 'POST') return error(405, 'method_not_allowed', 'Send it with POST.');

  let reviewer: string | null;
  try {
    reviewer = await deps.verifyCaller(req);
    if (!reviewer || !UUID.test(reviewer)) return error(401, 'not_signed_in', 'Sign in first.');
    if (!(await deps.isAdmin(req))) {
      return error(403, 'not_admin', 'Only the owner can do this.');
    }
  } catch (e) {
    console.error('Checking the caller failed:', nameOf(e));
    return error(500, 'failed', FAILED);
  }

  const body = await readBody(req);
  if (body instanceof Response) return body;

  try {
    switch (body.action) {
      case 'approve':
        return await approve(body, reviewer, deps);
      case 'add_rule':
        return await addRule(body, reviewer, deps);
      case 'recheck_rule':
        return await recheckRule(body, reviewer, deps);
      case 'publish_rules':
        return await publishRules(body, reviewer, deps);
      case 'check_again':
        return await checkAgain(body, reviewer, req, deps);
      default:
        return error(400, 'bad_request', 'Say what to do.');
    }
  } catch (e) {
    console.error(`The action "${String(body.action)}" failed:`, nameOf(e));
    return error(500, 'failed', FAILED);
  }
}

type Body = Record<string, unknown>;

async function readBody(req: Request): Promise<Body | Response> {
  const text = await req.text();
  if (text.length > MAX_BODY) return error(413, 'too_large', 'That’s too long.');
  try {
    const body: unknown = JSON.parse(text);
    if (isObject(body)) return body;
  } catch {
    // Said below.
  }
  return error(400, 'bad_request', 'Send it as JSON.');
}

async function approve(body: Body, reviewer: string, deps: Deps): Promise<Response> {
  const { submission_id: id } = body;
  if (typeof id !== 'string' || !UUID.test(id)) return bad('Say which suggestion.');
  const sent = readSent(body);
  if (sent instanceof Response) return sent;
  const rules = readRules(body.rules);
  if (!rules) return bad('Say which rules.');

  const done = await deps.findDone(sent.requestId);
  if (done) {
    if (done.action !== 'approve' || done.submission_id !== id) return bad(OTHER_REQUEST);
    return json(200, { status: 'approved', rule_ids: done.rule_ids, repeat: true });
  }

  const submission = await deps.loadSubmission(id);
  if (!submission) return error(404, 'not_found', 'That suggestion isn’t there any more.');
  const { lookup, evidence } = submission;
  const judged = await judge(
    rules,
    {
      ...sent.evidence,
      photo: Boolean(evidence?.file_path),
      link: Boolean(evidence?.link),
      note: Boolean(evidence?.note),
    },
    evidence && { id: submission.evidence_id, ...evidence },
    lookup,
    {
      listChanged: submission.label_fingerprint !== lookup?.ingredients?.fingerprint,
      existing: null,
    },
    sent,
    deps,
  );
  if (judged instanceof Response) return judged;

  return answer(
    await deps.approve({
      reviewer,
      submission: id,
      request_id: sent.requestId,
      approved: asStored(judged.check.rules.map((r) => r.rule)),
      evidence: { kind: sent.evidence.kind, date: sent.evidence.date, own: sent.evidence.own },
      checked: { ...judged.checked, evidence_id: submission.evidence_id, evidence },
      note: sent.note,
      details: judged.details,
    }),
  );
}

async function addRule(body: Body, reviewer: string, deps: Deps): Promise<Response> {
  const { barcode } = body;
  if (typeof barcode !== 'string' || !BARCODE.test(barcode)) return bad('Say which product.');
  const sent = readSent(body);
  if (sent instanceof Response) return sent;
  const rules = readRules(body.rules);
  if (!rules) return bad('Say which rules.');

  const store = (approved: ApprovalRule[], checked: unknown, details: unknown) =>
    deps.addRule({
      reviewer,
      barcode,
      request_id: sent.requestId,
      approved: asStored(approved),
      evidence: sent.evidence,
      checked,
      note: sent.note,
      details,
    });

  // For a request that's done: the database says whether it's the same one, and what it made. With no
  // list to compare with, it can't store another.
  const again = async () => answer(await store(rules, {}, {}));
  if (await deps.findDone(sent.requestId)) return again();

  const judged = await judge(
    rules,
    { ...sent.evidence, photo: false, link: false, note: false },
    null,
    await deps.loadProduct(barcode),
    { listChanged: false, existing: null },
    sent,
    deps,
    barcode,
  );
  if (judged instanceof Response) {
    // Refused because of the very rule another try of this request has just made.
    return (await deps.findDone(sent.requestId)) ? again() : judged;
  }
  return answer(
    await store(
      judged.check.rules.map((r) => r.rule),
      judged.checked,
      judged.details,
    ),
  );
}

/**
 * A new release: the rules that are active now, on the newest release's ingredient database. Its
 * version, a fingerprint of all of it, has to be what the page worked out from the rules it showed.
 */
async function publishRules(body: Body, reviewer: string, deps: Deps): Promise<Response> {
  const { request_id: id, based_on: basedOn, version } = body;
  if (typeof id !== 'string' || !UUID.test(id)) return bad('Send a request_id.');
  if (typeof basedOn !== 'string' || typeof version !== 'string' || !VERSION.test(version)) {
    return bad('Say what you were looking at.');
  }
  const requestId = id.toLowerCase();
  const publish = (rules: SourceRule[]) =>
    deps.publishRules({
      reviewer,
      request_id: requestId,
      based_on: basedOn,
      release_format: RELEASE_FORMAT,
      new_version: version,
      checked_rules: rules,
    });

  // For a request that's done: the database says whether it's the same one, and what it published,
  // before it compares anything.
  const again = async () => answer(await publish([]));
  if (await deps.findDone(requestId)) return again();

  const [release, rules] = await Promise.all([deps.loadRelease(), deps.loadActiveRules()]);
  const next = buildRelease(release.knowledgeBase, rules);
  if (release.version !== basedOn || next.version !== version) {
    // Another try of this request can have published it just now.
    return (await deps.findDone(requestId)) ? again() : error(409, 'changed', CHANGED);
  }
  const { problems } = readRelease(next);
  if (problems.length > 0) {
    return error(422, 'cannot_publish', `The rules don’t fit together: ${problems.join('; ')}.`);
  }
  return answer(await publish(next.rules));
}

async function recheckRule(body: Body, reviewer: string, deps: Deps): Promise<Response> {
  const { rule_id: id, barcode } = body;
  if (typeof id !== 'string' || !UUID.test(id)) return bad('Say which rule.');
  if (typeof barcode !== 'string' || !BARCODE.test(barcode)) return bad('Say which product.');
  const sent = readSent(body);
  if (sent instanceof Response) return sent;

  const done = await deps.findDone(sent.requestId);
  if (done) {
    if (done.action !== 'recheck_rule' || done.rule_id !== id) return bad(OTHER_REQUEST);
    return json(200, { status: 'active', repeat: true });
  }

  const existing = await deps.loadRule(id);
  if (!existing) return error(404, 'not_found', 'That rule isn’t active any more.');
  const lookup = await deps.loadProduct(barcode);
  const judged = await judge(
    [
      {
        ingredient: existing.ingredient,
        within: existing.within ?? null,
        comesFrom: existing.comesFrom,
      },
    ],
    { ...sent.evidence, photo: false, link: false, note: false },
    null,
    lookup,
    { listChanged: true, existing },
    sent,
    deps,
  );
  if (judged instanceof Response) return judged;

  return answer(
    await deps.recheckRule({
      reviewer,
      rule: id,
      barcode,
      request_id: sent.requestId,
      evidence: { kind: sent.evidence.kind, date: sent.evidence.date, own: sent.evidence.own },
      checked: judged.checked,
      note: sent.note,
      details: judged.details,
    }),
  );
}

/** Has the engine check the rules against everything as it is now, and compares with what was sent. */
async function judge(
  rules: ApprovalRule[],
  evidence: ApprovalEvidence,
  theirs: ShopperEvidence | null,
  lookup: Lookup,
  { listChanged, existing }: Pick<ApprovalContext, 'listChanged' | 'existing'>,
  sent: Sent,
  deps: Deps,
  /** The product's, when there's no suggestion or earlier rule to say which. */
  barcode: string | null = null,
) {
  const list = lookup?.ingredients;
  if (!lookup || !list) {
    return error(422, 'cannot_approve', 'We don’t have this product’s ingredient list.');
  }
  const release = await deps.loadRelease();
  const kb = release.knowledgeBase;
  const label = matchLabel(parseLabel(list.text), kb);
  const ingredients = ingredientsOf(label.ingredients).sort();
  // Before the rules themselves, so a rule that changes in between is noticed.
  const rulesState = await deps.rulesState(ingredients);
  const active = await deps.loadRules(ingredients);

  const product: Product = {
    barcode: lookup.barcode,
    ...(lookup.product?.product_line_id && { productLine: lookup.product.product_line_id }),
    ...(lookup.product?.brand_id && { brand: lookup.product.brand_id }),
    ...(lookup.product?.manufacturer_id && { manufacturer: lookup.product.manufacturer_id }),
  };
  const check = checkApproval(rules, evidence, {
    product,
    list: { text: list.text, fingerprint: list.fingerprint },
    label,
    places: labelPlaces(label, kb),
    rules: active,
    kb,
    today: deps.now().toISOString().slice(0, 10),
    listChanged,
    existing,
  });
  // What they saw comes first: a problem they couldn't have seen is news, not a mistake.
  if (sent.key !== approvalKey(check, list, release.version, evidence, theirs, barcode)) {
    return error(409, 'changed', CHANGED);
  }
  if (check.problems.length > 0) return error(422, 'cannot_approve', check.problems.join(' '));
  if (!check.rules.every((r) => sent.confirmed.includes(r.statement))) {
    return error(422, 'not_confirmed', 'Confirm what each rule says first.');
  }
  if (check.needsConfirmedEvidence && !sent.opened) {
    return error(422, 'not_confirmed', 'Open the evidence and confirm who it’s from first.');
  }

  return {
    check,
    checked: {
      fingerprint: list.fingerprint,
      format: RELEASE_FORMAT,
      release: release.version,
      ingredients,
      rules_state: rulesState,
    },
    details: {
      statements: check.rules.map((r) => r.statement),
      directions: check.rules.map((r) => ({
        direction: r.direction,
        safer_for: r.saferFor,
        stricter_for: r.stricterFor,
        related: r.related,
      })),
      effects: check.effects,
      opened_evidence: sent.opened,
      // What the effects were worked out from, beside the list and the release.
      rules_seen: rulesSeen(active, product, list.fingerprint, existing),
    },
  };
}

/**
 * The active rules the engine judged with, for the log, without copying every rule for these
 * ingredients each time: that grew with every rule made. In full, those for this product's scopes,
 * the only ones that can change its verdicts or be a second rule for the same spot; the stale among
 * them are named. Of the rest, only what the check read: where they say each ingredient comes from.
 * `checked.rules_state` fingerprints them all.
 */
export function rulesSeen(
  active: readonly SourceRule[],
  product: Product,
  fingerprint: string,
  existing: SourceRule | null,
): {
  count: number;
  covering: SourceRule[];
  stale: string[];
  sources: Record<string, string[][]>;
} {
  const scopeIds: Record<SourceRule['scope'], string | undefined> = {
    product: product.barcode,
    product_line: product.productLine,
    brand: product.brand,
    manufacturer: product.manufacturer,
  };
  // Whatever the market, so a rule for the same spot in another one is kept too.
  const covering = active.filter((r) => scopeIds[r.scope] === r.scopeId);
  const stale = rulesForProduct(covering, product, fingerprint).stale.map((r) => r.id);
  // As the check compares a claim with the other rules: without the one being checked again.
  const sources = new Map<string, Map<string, string[]>>();
  for (const rule of active) {
    if (covering.includes(rule) || rule.id === existing?.id) continue;
    const said = [...rule.comesFrom].sort();
    const seen = sources.get(rule.ingredient) ?? new Map<string, string[]>();
    seen.set(said.join(), said);
    sources.set(rule.ingredient, seen);
  }
  return {
    count: active.length,
    covering,
    stale,
    sources: Object.fromEntries(
      [...sources]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([ingredient, seen]) => [ingredient, [...seen.values()].sort()]),
    ),
  };
}

async function checkAgain(
  body: Body,
  reviewer: string,
  req: Request,
  deps: Deps,
): Promise<Response> {
  const { submission_id: id } = body;
  if (typeof id !== 'string' || !UUID.test(id)) return bad('Say which suggestion.');
  if (!deps.checkAgain) {
    return error(503, 'no_claude', 'The function has no Claude API key, so it can’t check again.');
  }
  const quota = await deps.useQuota(req);
  if (!quota.ok) return quota.response;
  const spendId = quota.spendId!;
  const outcome = await deps.checkAgain(id, reviewer, spendId);
  // A run that didn't start called no Claude: nothing to count. A settled one stays as it was.
  if (outcome === 'skipped') await deps.settleQuota(spendId, 0);
  return json(200, { outcome, quota: quota.quota });
}

/** What each way to make a rule count sends, besides the rule. */
interface Sent {
  requestId: string;
  evidence: Pick<ApprovalEvidence, 'kind' | 'date' | 'own'>;
  confirmed: string[];
  opened: boolean;
  key: string;
  note: string | null;
}

function readSent(body: Body): Sent | Response {
  const { request_id: requestId, evidence, confirmed, opened, key, note } = body;
  if (typeof requestId !== 'string' || !UUID.test(requestId)) return bad('Send a request_id.');
  if (typeof key !== 'string') return bad('Say what you were looking at.');
  if (!isTexts(confirmed)) return bad('Say what you confirmed.');
  if (note !== null && note !== undefined && typeof note !== 'string')
    return bad('Send a note as text.');
  if (typeof note === 'string' && note.length > MAX_NOTE) {
    return bad(`Keep the note to ${MAX_NOTE} characters.`);
  }
  if (!isObject(evidence)) return bad('Say what the evidence is.');
  const { kind, date, own } = evidence;
  if (kind !== null && !EVIDENCE_KINDS.includes(kind as EvidenceKind)) {
    return bad('Say what the evidence is.');
  }
  if (typeof date !== 'string') return bad('Say the date of the evidence.');
  if (
    own !== null &&
    !(isObject(own) && typeof own.link === 'string' && typeof own.note === 'string')
  ) {
    return bad('Send what you found as a link and a note.');
  }
  return {
    requestId: requestId.toLowerCase(),
    evidence: {
      kind: kind as EvidenceKind | null,
      date,
      own: own === null ? null : { link: String(own.link), note: String(own.note) },
    },
    confirmed,
    opened: opened === true,
    key,
    note: typeof note === 'string' ? note : null,
  };
}

function readRules(value: unknown): ApprovalRule[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 20) return null;
  const rules: ApprovalRule[] = [];
  for (const item of value as unknown[]) {
    if (!isObject(item)) return null;
    const { ingredient, within, comesFrom } = item;
    if (typeof ingredient !== 'string' || !DATA_ID.test(ingredient)) return null;
    if (within !== null && (typeof within !== 'string' || !DATA_ID.test(within))) return null;
    if (!isTexts(comesFrom) || !comesFrom.every((c) => DATA_ID.test(c))) return null;
    rules.push({ ingredient, within, comesFrom });
  }
  return rules;
}

/** Rules as the database functions take them. */
function asStored(rules: readonly ApprovalRule[]) {
  return rules.map(({ ingredient, within, comesFrom }) => ({
    ingredient,
    within,
    comes_from: comesFrom,
  }));
}

/** A database function's answer. Its own refusals have a message the page can show. */
function answer(result: RpcResult): Response {
  if (result.ok) return json(200, result.result);
  console.error('The database refused:', result.code);
  switch (result.code) {
    case 'PT409':
      return error(409, 'changed', result.message);
    case 'P0002':
      return error(404, 'not_found', result.message);
    case '22023':
      return error(422, 'cannot_approve', result.message);
    case '42501':
      return error(403, 'not_admin', 'Only the owner can do this.');
    default:
      return error(500, 'failed', FAILED);
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTexts(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string');
}

function nameOf(e: unknown): string {
  return e instanceof Error ? `${e.name}: ${e.message}` : 'unknown error';
}

function bad(message: string): Response {
  return error(400, 'bad_request', message);
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function error(status: number, code: string, message: string): Response {
  return json(status, { error: code, message });
}
