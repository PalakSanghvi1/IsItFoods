/**
 * The admin function's actions for brand rules with a list of products (build plan step 5.6b;
 * docs/architecture.md, "Brand rules with a list of products"). Each has the rules engine check what
 * it can, with its own copy of everything, and the database function it calls checks again, under the
 * rules lock, that nothing has changed since:
 *
 * - { action: 'write_brand_rule', request_id, brand_rule, evidence, exceptions }: a brand rule, stored
 *   as a draft, on a maker's statement or a certification the owner gives
 * - { action: 'store_members', brand_rule_id, members: [{ barcode, key }], confirmed, opened,
 *   left_out }: a batch of its products, each checked on its own list with the brand rule's evidence
 *   (checkMember), stored as drafts. `key` is what the owner was looking at for each (memberKey),
 *   `confirmed` the statements they ticked. Answers each product's outcome.
 * - { action: 'activate_members', brand_rule_id, request_id, drafts, note }: makes the drafts active
 *   together, once the engine has checked that the brand rule still takes each in. `drafts` is the
 *   page's draftsKey of the products it confirmed.
 * - { action: 'add_exception', brand_rule_id, request_id, exception, retire, note }: an exception,
 *   which retires the members it names. `retire` is the members the page showed it would retire.
 * - { action: 'recheck_member', rule_id, request_id, confirmed, opened, key, note }: a member checked
 *   again against its product's changed list, with the brand rule's own evidence (recheckMember).
 *
 * Retiring a member or a brand rule, and removing an exception, need no engine: the page calls those
 * database functions itself.
 */
import {
  brandEvidenceProblems,
  checkMember,
  draftsKey,
  memberRules,
  readMember,
  recheckMember as recheckWithBrand,
  type BrandEvidence,
  type MemberCheck,
  type MemberProduct,
  type ReadMember,
} from '../../../packages/engine/src/review/members.ts';
import {
  brandRuleProblems,
  brandTakesIn,
  isException,
  type BrandRule,
  type BrandRuleException,
} from '../../../packages/engine/src/rules/brand.ts';
import { RELEASE_FORMAT } from '../../../packages/engine/src/release/release.ts';
import {
  EVIDENCE_KINDS,
  validateRules,
  type EvidenceKind,
  type SourceRule,
} from '../../../packages/engine/src/rules/rules.ts';
import type { KnowledgeBaseRelease } from '../../../packages/engine/src/release/release.ts';
import type { RpcResult } from '../_shared/supabase-rest.ts';
import {
  answer,
  bad,
  BARCODE,
  CHANGED,
  DATA_ID,
  error,
  isObject,
  isTexts,
  json,
  OTHER_REQUEST,
  readNote,
  UUID,
  type Body,
} from './http.ts';

/** At most this many products in one batch: within an Edge Function's CPU time (step 5.6c). */
export const MAX_MEMBERS = 100;
const MAX_EXCEPTIONS = 500;

/** A brand rule as the database keeps it, with its evidence and exceptions. */
export interface StoredBrandRule {
  id: string;
  name: string;
  status: 'draft' | 'active' | 'retired';
  rule: BrandRule;
  evidence: BrandEvidence;
  /** The ids of its exceptions, as read, so the database can tell whether they've changed since. */
  exceptionIds: string[];
}

/** brand_product_facts: one product as our sources describe it. */
export interface ProductFacts {
  barcode: string;
  found: boolean;
  market: string;
  name: string | null;
  brand_name: string | null;
  brand_owner: string | null;
  off: { name: string | null; brands: string | null } | null;
  product: {
    name: string | null;
    brand: string | null;
    size: string | null;
    brand_id: string | null;
    product_line_id: string | null;
    manufacturer_id: string | null;
  };
  ingredients: { text: string; source: string; source_date: string; fingerprint: string } | null;
}

/** A draft member, as the drafts table has it. */
export interface DraftRow {
  rule_id: string;
  barcode: string;
  key: string;
}

export interface BrandDeps {
  /** A brand rule, with its evidence and exceptions, or null. */
  loadBrandRule(id: string): Promise<StoredBrandRule | null>;
  /** brand_product_facts, without the lists unless asked. */
  loadBrandProducts(barcodes: string[], withLists: boolean): Promise<ProductFacts[]>;
  /** The brand rule's drafts. */
  loadDrafts(brandRuleId: string): Promise<DraftRow[]>;
  /** The brand rule's active members: their rule ids and barcodes. */
  loadMembers(brandRuleId: string): Promise<{ id: string; barcode: string }[]>;
  /** The brand rule a rule is a member of, or null. */
  loadMembership(ruleId: string): Promise<string | null>;
  /** The newest published release of the ingredient database. */
  loadRelease(): Promise<KnowledgeBaseRelease>;
  /** Every active rule for these ingredients, by id. */
  loadRules(ingredients: string[]): Promise<SourceRule[]>;
  /** An active rule, or null. */
  loadRule(id: string): Promise<SourceRule | null>;
  /** rules_state for these ingredients. */
  rulesState(ingredients: string[]): Promise<string>;
  /** What this request already did, when it's sent again after a lost answer. */
  findDone(requestId: string): Promise<{ action: string } | null>;
  /** The database functions, with the service role. */
  storeBrandRule(args: Record<string, unknown>): Promise<RpcResult>;
  storeMembers(args: Record<string, unknown>): Promise<RpcResult>;
  activateMembers(args: Record<string, unknown>): Promise<RpcResult>;
  addException(args: Record<string, unknown>): Promise<RpcResult>;
  recheckMember(args: Record<string, unknown>): Promise<RpcResult>;
  now(): Date;
}

/** A product as the engine reads it, from brand_product_facts. */
export function memberProduct(facts: ProductFacts): MemberProduct {
  return {
    facts: {
      barcode: facts.barcode,
      market: facts.market,
      name: facts.name,
      brandName: facts.brand_name,
      brandOwner: facts.brand_owner,
      off: facts.off,
    },
    product: {
      barcode: facts.barcode,
      ...(facts.product.product_line_id && { productLine: facts.product.product_line_id }),
      ...(facts.product.brand_id && { brand: facts.product.brand_id }),
      ...(facts.product.manufacturer_id && { manufacturer: facts.product.manufacturer_id }),
    },
    list: facts.ingredients
      ? { text: facts.ingredients.text, fingerprint: facts.ingredients.fingerprint }
      : null,
  };
}

// Writing a brand rule

export async function writeBrandRule(
  body: Body,
  reviewer: string,
  deps: BrandDeps,
): Promise<Response> {
  const { request_id: requestId, brand_rule: sent, evidence, exceptions } = body;
  if (typeof requestId !== 'string' || !UUID.test(requestId)) return bad('Send a request_id.');
  if (!isObject(sent)) return bad('Say what the brand rule is.');
  const { name, brand_texts: texts, brand_owners: owners, ingredient, within } = sent;
  const { comes_from: comesFrom, uses_all: usesAll } = sent;
  if (typeof name !== 'string' || !isTexts(texts) || !isTexts(owners)) {
    return bad('Say the brand’s name, its names in our data and its makers.');
  }
  if (
    typeof ingredient !== 'string' ||
    !DATA_ID.test(ingredient) ||
    (within !== null && (typeof within !== 'string' || !DATA_ID.test(within))) ||
    !isTexts(comesFrom) ||
    !comesFrom.every((c) => DATA_ID.test(c)) ||
    (usesAll !== undefined && usesAll !== true)
  ) {
    return bad('Say which ingredient, where, and where it comes from.');
  }
  const said = readEvidence(evidence);
  if (said instanceof Response) return said;
  const kept = readExceptions(exceptions);
  if (kept instanceof Response) return kept;

  const release = await deps.loadRelease();
  const kb = release.knowledgeBase;
  const rule: BrandRule = {
    brandTexts: texts,
    brandOwners: owners,
    market: 'US',
    ingredient,
    ...(within !== null && { within }),
    comesFrom,
    ...(usesAll && { usesAll }),
    evidence: { kind: said.kind, date: said.date },
    exceptions: kept.map(({ exception }) => exception),
  };
  const problems = [
    ...(name.trim() === '' ? ['Give the brand’s name.'] : []),
    ...brandRuleProblems(rule, kb),
    ...brandEvidenceProblems(said, today(deps)),
    ...sourceProblems(rule, release),
    ...kept.flatMap(({ note, why }) =>
      note.trim() === '' || !['evidence', 'look_alike', 'left_out'].includes(why)
        ? ['Give each exception why, and a note.']
        : [],
    ),
  ];
  if (problems.length > 0) {
    return error(422, 'cannot_approve', [...new Set(problems)].join(' '));
  }

  return answer(
    await deps.storeBrandRule({
      reviewer,
      request_id: requestId.toLowerCase(),
      rule: {
        name,
        brand_texts: texts,
        brand_owners: owners,
        ingredient,
        within,
        comes_from: comesFrom,
        ...(usesAll && { uses_all: true }),
      },
      evidence: said,
      exceptions: kept.map(({ exception, why, note }) => ({ ...exception, why, note })),
    }),
  );
}

/**
 * Where it says the ingredient comes from is some, not all, of the places our database lists. That
 * the maker uses all of them says something even when it's every one.
 */
function sourceProblems(rule: BrandRule, release: KnowledgeBaseRelease): string[] {
  const entry = release.knowledgeBase.ingredients.find((i) => i.id === rule.ingredient);
  if (!entry) return [];
  const offered = entry.mayComeFrom ?? [];
  if (!rule.comesFrom.every((c) => offered.includes(c))) {
    return ['Pick where it comes from, from the places our database lists.'];
  }
  if (!rule.usesAll && offered.every((c) => rule.comesFrom.includes(c))) {
    return ['That’s every place it can come from, so the brand rule would say nothing.'];
  }
  return [];
}

// Storing a batch of products as drafts

/** A product's outcome in a batch. */
interface Outcome {
  barcode: string;
  outcome: string;
  rule_id?: string;
  why?: string;
  problems?: string[];
}

export async function storeMembers(
  body: Body,
  reviewer: string,
  deps: BrandDeps,
): Promise<Response> {
  const { brand_rule_id: id, members, confirmed, opened, left_out: leftOut = [] } = body;
  if (typeof id !== 'string' || !UUID.test(id)) return bad('Say which brand rule.');
  if (
    !Array.isArray(members) ||
    members.length > MAX_MEMBERS ||
    !members.every(
      (m) =>
        isObject(m) &&
        typeof m.barcode === 'string' &&
        BARCODE.test(m.barcode) &&
        typeof m.key === 'string',
    )
  ) {
    return bad(`Send at most ${MAX_MEMBERS} products at a time, each with what you saw.`);
  }
  const sent = members as { barcode: string; key: string }[];
  if (!isTexts(leftOut) || leftOut.length > 500 || !leftOut.every((b) => BARCODE.test(b))) {
    return bad('Say which products are left out, by barcode.');
  }
  const barcodes = sent.map((m) => m.barcode);
  if (new Set([...barcodes, ...leftOut]).size !== barcodes.length + leftOut.length) {
    return bad('Name each product once.');
  }
  if (barcodes.length + leftOut.length === 0) return bad('Say which products.');
  if (!isTexts(confirmed)) return bad('Say what you confirmed.');

  const brand = await deps.loadBrandRule(id);
  if (!brand) return error(404, 'not_found', 'That brand rule isn’t there any more.');
  if (brand.status === 'retired') {
    return error(409, 'changed', 'That brand rule has been retired.');
  }

  const release = await deps.loadRelease();
  const kb = release.knowledgeBase;
  const facts = new Map(
    (barcodes.length > 0 ? await deps.loadBrandProducts(barcodes, true) : []).map((f) => [
      f.barcode,
      f,
    ]),
  );
  const read = new Map<string, ReadMember>();
  for (const [barcode, f] of facts) read.set(barcode, readMember(memberProduct(f), kb));
  // The ingredients on any of their lists, and the brand rule's own, so a product's rule for the spot
  // is found even where its list no longer has the ingredient (memberRules).
  const ingredients = [
    ...new Set([...[...read.values()].flatMap((r) => r.ingredients), brand.rule.ingredient]),
  ].sort();
  // Before the rules themselves, so a rule that changes in between is noticed.
  const rulesState = await deps.rulesState(ingredients);
  const active = await deps.loadRules(ingredients);
  // Checked once for the batch, not again for each product: a brand rule can have thousands. If
  // something is wrong with one, checkApproval goes through them itself and says so.
  const rulesValid = validateRules(active, kb).length === 0;
  const memberIds = new Set((await deps.loadMembers(id)).map((m) => m.id));
  const now = today(deps);

  const outcomes: Outcome[] = [];
  const ready: { sent: { barcode: string; key: string }; product: ReadMember; result: Ready }[] =
    [];
  for (const one of sent) {
    const product = read.get(one.barcode);
    if (!product?.facts || !facts.get(one.barcode)?.found) {
      outcomes.push({ barcode: one.barcode, outcome: 'not_found' });
      continue;
    }
    const result = checkMember(brand.rule, brand.evidence, product, {
      rules: memberRules(active, brand.rule, product),
      rulesValid,
      members: memberIds,
      kb,
      release: release.version,
      today: now,
    });
    const outcome = asOutcome(one, result);
    if (outcome) outcomes.push(outcome);
    else ready.push({ sent: one, product, result: result as Ready });
  }

  if (
    !ready.every(({ result }) => result.check.rules.every((r) => confirmed.includes(r.statement)))
  ) {
    return error(422, 'not_confirmed', 'Confirm what each rule says first.');
  }
  if (ready.some(({ result }) => result.check.needsConfirmedEvidence) && opened !== true) {
    return error(422, 'not_confirmed', 'Open the evidence and confirm who it’s from first.');
  }

  // Every product it didn't ready, so no draft of it from an earlier try is left to hold the others up.
  const dropped = outcomes.map((o) => o.barcode);
  if (ready.length > 0 || leftOut.length > 0 || dropped.length > 0) {
    const stored = await deps.storeMembers({
      reviewer,
      brand_rule: id,
      checked: {
        format: RELEASE_FORMAT,
        release: release.version,
        ingredients,
        rules_state: rulesState,
      },
      members: ready.map(({ sent: one, product, result }) => ({
        barcode: one.barcode,
        fingerprint: product.list!.fingerprint,
        key: result.key,
        ingredients: product.ingredients,
        product: {
          brand_id: product.product.brand ?? null,
          product_line_id: product.product.productLine ?? null,
          manufacturer_id: product.product.manufacturer ?? null,
        },
        details: memberDetails(result, opened === true, active, product),
      })),
      exceptions_seen: brand.exceptionIds,
      left_out: leftOut,
      dropped,
    });
    if (!stored.ok) return answer(stored);
    outcomes.push(...(stored.result as { products: Outcome[] }).products);
  }

  return json(200, {
    products: outcomes.sort((a, b) => (a.barcode < b.barcode ? -1 : 1)),
    left_out: leftOut.length,
  });
}

type Ready = Extract<MemberCheck, { state: 'ready' }>;

/** A product the engine doesn't leave ready, as its outcome; null for one that's ready. */
function asOutcome(sent: { barcode: string; key: string }, result: MemberCheck): Outcome | null {
  const { barcode } = sent;
  switch (result.state) {
    case 'ready':
      return result.key === sent.key ? null : { barcode, outcome: 'changed' };
    case 'refused':
      return result.key === sent.key
        ? { barcode, outcome: 'refused', problems: result.problems }
        : { barcode, outcome: 'changed' };
    case 'member':
    case 'has_rule':
      return { barcode, outcome: result.state, rule_id: result.ruleId };
    case 'not_taken_in':
      return { barcode, outcome: 'not_taken_in', why: result.why };
    default:
      return { barcode, outcome: result.state };
  }
}

/**
 * What the log keeps about one product: what its rule says, which way it goes, what it changes, and
 * the rules it met. Only the effects that change, to keep a log of thousands of products small; the
 * list's text is in its label.
 */
function memberDetails(result: Ready, opened: boolean, active: SourceRule[], product: ReadMember) {
  const [rule] = result.check.rules;
  return {
    statement: rule?.statement ?? null,
    direction: rule?.direction ?? null,
    safer_for: rule?.saferFor ?? [],
    stricter_for: rule?.stricterFor ?? [],
    related: rule?.related.map((r) => ({ kind: r.kind, rule_id: r.ruleId })) ?? [],
    changes: result.check.effects
      .filter((e) => e.before !== e.after)
      .map((e) => [e.diet, e.preset, e.before, e.after]),
    opened_evidence: opened,
    covering: active
      .filter((r) => r.scope === 'product' && r.scopeId === product.product.barcode)
      .map((r) => r.id),
    key: result.key,
  };
}

// Making the drafts active

export async function activateMembers(
  body: Body,
  reviewer: string,
  deps: BrandDeps,
): Promise<Response> {
  const { brand_rule_id: id, request_id: requestId, drafts: shown } = body;
  if (typeof id !== 'string' || !UUID.test(id)) return bad('Say which brand rule.');
  if (typeof requestId !== 'string' || !UUID.test(requestId)) return bad('Send a request_id.');
  if (typeof shown !== 'string') return bad('Say which products you confirmed.');
  const note = readNote(body.note);
  if (note instanceof Response) return note;
  const request = requestId.toLowerCase();

  const activate = (
    drafts: DraftRow[],
    notTakenIn: { rule_id: string; why: string }[],
    exceptions: string[] = [],
  ) =>
    deps.activateMembers({
      reviewer,
      brand_rule: id,
      request_id: request,
      release_format: RELEASE_FORMAT,
      drafts: drafts.map((d) => ({ rule_id: d.rule_id, key: d.key })),
      not_taken_in: notTakenIn,
      exceptions_seen: exceptions,
      note,
      details: {},
    });
  // For a request that's done: the database says whether it's the same one, and what it did.
  if (await deps.findDone(request)) return answer(await activate([], []));

  const brand = await deps.loadBrandRule(id);
  if (!brand) return error(404, 'not_found', 'That brand rule isn’t there any more.');
  if (brand.status === 'retired') {
    return error(409, 'changed', 'That brand rule has been retired.');
  }
  const drafts = await deps.loadDrafts(id);
  if (draftsKey(drafts) !== shown) {
    // Another try of this request can have made them active just now.
    return (await deps.findDone(request))
      ? answer(await activate([], []))
      : error(409, 'changed', 'Its products have changed since you confirmed them. Look again.');
  }

  // Whether the brand rule still takes each in: an import can change a product's brand or name.
  const facts = new Map(
    (
      await deps.loadBrandProducts(
        drafts.map((d) => d.barcode),
        false,
      )
    ).map((f) => [f.barcode, f]),
  );
  const notTakenIn = drafts.flatMap((d) => {
    const f = facts.get(d.barcode);
    if (!f?.found) return [{ rule_id: d.rule_id, why: 'not_found' }];
    const taken = brandTakesIn(brand.rule, memberProduct(f).facts);
    return taken.takenIn ? [] : [{ rule_id: d.rule_id, why: taken.why }];
  });
  return answer(await activate(drafts, notTakenIn, brand.exceptionIds));
}

// Exceptions

export async function addException(
  body: Body,
  reviewer: string,
  deps: BrandDeps,
): Promise<Response> {
  const { brand_rule_id: id, request_id: requestId, exception, retire } = body;
  if (typeof id !== 'string' || !UUID.test(id)) return bad('Say which brand rule.');
  if (typeof requestId !== 'string' || !UUID.test(requestId)) return bad('Send a request_id.');
  const read = readExceptions([exception]);
  if (read instanceof Response) return read;
  const [kept] = read;
  if (!isTexts(retire) || !retire.every((r) => UUID.test(r))) {
    return bad('Say which of its products it takes out.');
  }
  const note = readNote(body.note);
  if (note instanceof Response) return note;
  const request = requestId.toLowerCase();

  const add = (members: string[]) =>
    deps.addException({
      reviewer,
      brand_rule: id,
      request_id: request,
      new_exception: { ...kept!.exception, why: kept!.why, note: kept!.note },
      retire: retire.map((r) => r.toLowerCase()),
      members,
      note,
    });
  if (await deps.findDone(request)) return answer(await add([]));

  const brand = await deps.loadBrandRule(id);
  if (!brand) return error(404, 'not_found', 'That brand rule isn’t there any more.');
  if (brand.status !== 'active') return error(409, 'changed', 'That brand rule isn’t in use.');
  const members = await deps.loadMembers(id);
  const facts = new Map(
    (members.length > 0
      ? await deps.loadBrandProducts(
          members.map((m) => m.barcode),
          false,
        )
      : []
    ).map((f) => [f.barcode, f]),
  );
  const named = members
    .filter((m) => {
      const f = facts.get(m.barcode);
      return f && isException(kept!.exception, memberProduct(f).facts);
    })
    .map((m) => m.id)
    .sort();
  const shown = [...new Set(retire.map((r) => r.toLowerCase()))].sort();
  if (named.join() !== shown.join()) {
    return (await deps.findDone(request))
      ? answer(await add([]))
      : error(409, 'changed', 'The products it takes out have changed. Look at them again.');
  }
  return answer(await add(members.map((m) => m.id)));
}

// Checking a member again

export async function recheckMember(
  body: Body,
  reviewer: string,
  deps: BrandDeps,
): Promise<Response> {
  const { rule_id: id, request_id: requestId, confirmed, opened, key } = body;
  if (typeof id !== 'string' || !UUID.test(id)) return bad('Say which rule.');
  if (typeof requestId !== 'string' || !UUID.test(requestId)) return bad('Send a request_id.');
  if (typeof key !== 'string') return bad('Say what you were looking at.');
  if (!isTexts(confirmed)) return bad('Say what you confirmed.');
  const note = readNote(body.note);
  if (note instanceof Response) return note;
  const request = requestId.toLowerCase();

  const store = (checked: unknown, details: unknown) =>
    deps.recheckMember({
      reviewer,
      rule: id,
      request_id: request,
      checked,
      note,
      details,
    });
  const done = await deps.findDone(request);
  if (done) {
    if (done.action !== 'recheck_member') return bad(OTHER_REQUEST);
    return answer(await store({}, {}));
  }

  const brandRuleId = await deps.loadMembership(id);
  if (!brandRuleId) {
    return error(
      422,
      'cannot_approve',
      'That rule isn’t in a brand rule. Check it again as a product’s rule, with new evidence.',
    );
  }
  const [brand, existing] = await Promise.all([deps.loadBrandRule(brandRuleId), deps.loadRule(id)]);
  if (!existing) return error(404, 'not_found', 'That rule isn’t active any more.');
  if (!brand || brand.status !== 'active') {
    return error(409, 'changed', 'Its brand rule isn’t in use.');
  }
  const [facts] = await deps.loadBrandProducts([existing.scopeId], true);
  if (!facts?.found || facts.ingredients === null) {
    return error(422, 'cannot_approve', 'We don’t have this product’s ingredient list.');
  }
  const release = await deps.loadRelease();
  const kb = release.knowledgeBase;
  const product = readMember(memberProduct(facts), kb);
  const rulesState = await deps.rulesState(product.ingredients);
  const active = product.ingredients.length > 0 ? await deps.loadRules(product.ingredients) : [];
  const result = recheckWithBrand(brand.rule, brand.evidence, existing, product, {
    rules: active,
    kb,
    release: release.version,
    today: today(deps),
  });
  if (result.state === 'not_taken_in') {
    return error(
      422,
      'cannot_approve',
      'The brand rule doesn’t take this product in now. Keep it as it is, or retire it.',
    );
  }
  if (result.state === 'no_list') {
    return error(422, 'cannot_approve', 'We don’t have this product’s ingredient list.');
  }
  // What they saw comes first: a problem they couldn't have seen is news, not a mistake.
  if (result.key !== key) return error(409, 'changed', CHANGED);
  if (result.state === 'refused') {
    return error(422, 'cannot_approve', result.problems.join(' '));
  }
  if (!result.check.rules.every((r) => confirmed.includes(r.statement))) {
    return error(422, 'not_confirmed', 'Confirm what each rule says first.');
  }
  if (result.check.needsConfirmedEvidence && opened !== true) {
    return error(422, 'not_confirmed', 'Open the evidence and confirm who it’s from first.');
  }

  return answer(
    await store(
      {
        fingerprint: facts.ingredients.fingerprint,
        format: RELEASE_FORMAT,
        release: release.version,
        ingredients: product.ingredients,
        rules_state: rulesState,
      },
      memberDetails(result, opened === true, active, product),
    ),
  );
}

// Reading what the page sends

function readEvidence(value: unknown): BrandEvidence | Response {
  if (!isObject(value)) return bad('Say what the evidence is.');
  const { kind, date, link, note } = value;
  if (!EVIDENCE_KINDS.includes(kind as EvidenceKind)) return bad('Say what the evidence is.');
  if (typeof date !== 'string') return bad('Say the date of the evidence.');
  if ((link !== null && typeof link !== 'string') || (note !== null && typeof note !== 'string')) {
    return bad('Send the evidence as a link and a note.');
  }
  return {
    kind: kind as EvidenceKind,
    date,
    link: typeof link === 'string' ? link : null,
    note: typeof note === 'string' ? note : null,
  };
}

function readExceptions(
  value: unknown,
): { exception: BrandRuleException; why: string; note: string }[] | Response {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_EXCEPTIONS) {
    return bad(`Send at most ${MAX_EXCEPTIONS} exceptions.`);
  }
  const read: { exception: BrandRuleException; why: string; note: string }[] = [];
  for (const item of value as unknown[]) {
    if (!isObject(item) || typeof item.why !== 'string' || typeof item.note !== 'string') {
      return bad('Say what each exception is, why, and a note.');
    }
    const { barcode, words } = item;
    if (typeof barcode === 'string' && words === undefined && BARCODE.test(barcode)) {
      read.push({ exception: { barcode }, why: item.why, note: item.note });
    } else if (typeof words === 'string' && barcode === undefined && words.length <= 200) {
      read.push({ exception: { words }, why: item.why, note: item.note });
    } else {
      return bad('An exception is a product’s barcode, or words in its name.');
    }
  }
  return read;
}

function today(deps: Pick<BrandDeps, 'now'>): string {
  return deps.now().toISOString().slice(0, 10);
}
