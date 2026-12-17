/**
 * One approval of a brand rule and its products, as the several requests it takes (admin-review's
 * write_brand_rule, store_members and activate_members): the brand rule as a draft, its products as
 * drafts a batch at a time, then all of them made to count together. Nothing counts until the last
 * one, so a run that stops leaves only drafts, and running it again carries on without storing
 * anything twice. Covering more products with a brand rule in use is the same run without writing it
 * (step 5.6e), and so is checking its changed products again, one request each. Plain and tested,
 * with the requests passed in.
 */
import { draftsKey } from '@isitfoods/engine';
import type { LookedAt, SentException } from '../api/types.ts';
import { lookedAt } from './brand-news.ts';
import { NOT_TAKEN_IN, type Judged, type Stated } from './brand-rule.ts';

/** The requests, as api/client.ts makes them. */
export interface RunRequests {
  write(sent: {
    request_id: string;
    brand_rule: {
      name: string;
      brand_texts: string[];
      brand_owners: string[];
      ingredient: string;
      within: string | null;
      comes_from: string[];
      uses_all?: true;
    };
    evidence: Stated['evidence'];
    exceptions: SentException[];
  }): Promise<{ brand_rule_id: string }>;
  store(sent: {
    brand_rule_id: string;
    members: { barcode: string; key: string }[];
    confirmed: string[];
    opened: boolean;
    left_out: string[];
  }): Promise<{
    products: { barcode: string; outcome: string; why?: string; problems?: string[] }[];
  }>;
  drafts(brandRuleId: string): Promise<{ barcode: string }[]>;
  drop(brandRuleId: string, barcodes: string[]): Promise<unknown>;
  activate(sent: {
    brand_rule_id: string;
    request_id: string;
    drafts: string;
    note: string | null;
  }): Promise<{ rule_ids: string[]; refused: { barcode: string; why: string }[] }>;
  /** `changed`: those whose list isn't the one that was looked at, which stay. */
  putAway(brandRuleId: string, products: readonly LookedAt[]): Promise<{ changed: string[] }>;
}

/** What the owner approved. */
export interface Approval {
  stated: Stated;
  exceptions: SentException[];
  chosen: readonly Pick<Judged, 'barcode' | 'key' | 'statement'>[];
  /** Products it could cover that aren't ticked: kept out, as the brand rule is being written. */
  leftOut: readonly string[];
  /** The same for a brand rule in use: put away once the others count, until their list changes. */
  putAway?: readonly LookedAt[];
  opened: boolean;
  note: string | null;
}

/**
 * What the owner approves, from what's on screen. The products it could cover that aren't ticked
 * become exceptions while the brand rule is being written, and are put away once it's in use.
 */
export function approvalOf({
  stated,
  exceptions,
  chosen,
  notTicked,
  inUse,
  opened,
  note,
}: {
  stated: Stated;
  exceptions: SentException[];
  chosen: readonly Judged[];
  notTicked: readonly Judged[];
  inUse: boolean;
  opened: boolean;
  note: string;
}): Approval {
  return {
    stated,
    exceptions: inUse ? [] : exceptions,
    chosen,
    leftOut: inUse ? [] : notTicked.map((j) => j.barcode),
    putAway: inUse ? notTicked.map(lookedAt) : [],
    opened,
    note: note.trim() || null,
  };
}

/**
 * What a run has done so far, kept by the page between tries: sending a request again with the same
 * id does it once.
 */
export interface RunState {
  /** The id the brand rule is written with, or a new one when what it says has changed since. */
  writeId: string;
  /** What it was sent with, to tell whether that has changed. */
  written: string | null;
  /** The stored draft's id, once it's known. */
  brandRuleId: string | null;
  activateId: string;
  /**
   * Sent to be made active, with no answer yet: which drafts, why others weren't stored, and what
   * was to be put away then.
   */
  activating: { drafts: string; not: NotStored[]; putAway: readonly LookedAt[] } | null;
}

export function newRun(brandRuleId: string | null, id: () => string): RunState {
  return { writeId: id(), written: null, brandRuleId, activateId: id(), activating: null };
}

export interface NotStored {
  barcode: string;
  why: string;
}

export interface Done {
  brandRuleId: string;
  /** The brand rule is in use: the last request was answered, even if it covers none of them. */
  active: boolean;
  covered: number;
  /** Products that were ticked and aren't covered, and why. */
  not: NotStored[];
  /** How many that weren't ticked are put away now. */
  putAway: number;
  /** How many of those to put away weren't, or may not be, so they can still be waiting. */
  stillWaiting: number;
}

export interface Progress {
  /** Products sent so far, of those ticked. */
  sent: number;
  of: number;
}

/** The page went away: nothing more is sent, so nothing starts to count that nobody sees. */
export class Stopped extends Error {}

/** Batches of this many products. The function takes 100: fewer keeps each request short. */
const MAX_PRODUCTS = 50;
const MAX_LEFT_OUT = 500;
/** The function takes 100,000 characters, and statements name every place on a product's list. */
const MAX_CHARACTERS = 80_000;

interface Batch {
  members: { barcode: string; key: string }[];
  confirmed: string[];
  left_out: string[];
}

/**
 * The requests that store the products. Those left out go first, so if the run stops, what's not
 * decided yet is only what was ticked and not stored.
 */
export function batchesOf(
  chosen: Approval['chosen'],
  leftOut: readonly string[],
  most = { products: MAX_PRODUCTS, characters: MAX_CHARACTERS },
): Batch[] {
  const batches: Batch[] = [];
  let size = 0;
  for (const { barcode, key, statement } of chosen) {
    const last = batches.at(-1);
    const added = 60 + (last?.confirmed.includes(statement) ? 0 : JSON.stringify(statement).length);
    if (
      last === undefined ||
      last.members.length >= most.products ||
      size + added > most.characters
    ) {
      batches.push({ members: [{ barcode, key }], confirmed: [statement], left_out: [] });
      size = 60 + JSON.stringify(statement).length;
      continue;
    }
    last.members.push({ barcode, key });
    if (!last.confirmed.includes(statement)) last.confirmed.push(statement);
    size += added;
  }
  const out: Batch[] = [];
  for (let i = 0; i < leftOut.length; i += MAX_LEFT_OUT) {
    out.push({ members: [], confirmed: [], left_out: leftOut.slice(i, i + MAX_LEFT_OUT) });
  }
  return [...out, ...batches];
}

/**
 * Runs an approval, or carries on with one that stopped. `state` is changed as it goes. Throws what
 * a request throws: the page says it and, when it was refused because things changed, loads them
 * again.
 */
export async function runApproval(
  approval: Approval,
  state: RunState,
  requests: RunRequests,
  {
    id,
    progress,
    stopped,
  }: { id: () => string; progress: (p: Progress) => void; stopped: () => boolean },
): Promise<Done> {
  const { stated, exceptions, chosen, leftOut, putAway = [], opened, note } = approval;
  const go = () => {
    if (stopped()) throw new Stopped();
  };
  // Last, so a run that stops hides nothing. If it fails, they only come up again.
  const putThemAway = async (brandRuleId: string, products: readonly LookedAt[]) => {
    if (products.length === 0) return 0;
    const put = async () => {
      const { changed } = await requests.putAway(brandRuleId, products);
      return products.length - changed.length;
    };
    try {
      // Sent twice, it's done once, so a lost answer only takes asking again.
      return await put().catch(put);
    } catch {
      return 0;
    }
  };
  const activate = async (
    drafts: string,
    not: NotStored[],
    away: readonly LookedAt[],
  ): Promise<Done> => {
    const brandRuleId = state.brandRuleId!;
    state.activating = { drafts, not, putAway: away };
    let answer: Awaited<ReturnType<RunRequests['activate']>>;
    try {
      answer = await requests.activate({
        brand_rule_id: brandRuleId,
        request_id: state.activateId,
        drafts,
        note,
      });
    } catch (e) {
      // Refused: nothing was made active, so the products are stored again first.
      if (isRefusal(e)) state.activating = null;
      throw e;
    }
    // Answered, so it's done: anything after this would be another approval.
    state.activating = null;
    state.activateId = id();
    const gone = await putThemAway(brandRuleId, away);
    return {
      brandRuleId,
      active: true,
      covered: answer.rule_ids.length,
      not: [...not, ...answer.refused.map((r) => ({ barcode: r.barcode, why: whyNot(r.why) }))],
      putAway: gone,
      stillWaiting: away.length - gone,
    };
  };

  // Its answer was lost: the same request again says what it did, or does it now. It's for what was
  // confirmed then, whatever the page shows since: once they count, they can't be ticked any more.
  if (state.activating !== null && state.brandRuleId !== null) {
    const { drafts, not, putAway: away } = state.activating;
    return activate(drafts, not, away);
  }

  if (state.brandRuleId === null) {
    const rule = {
      name: stated.name,
      brand_texts: stated.rule.brandTexts,
      brand_owners: stated.rule.brandOwners,
      ingredient: stated.rule.ingredient,
      within: stated.rule.within ?? null,
      comes_from: stated.rule.comesFrom,
      ...(stated.rule.usesAll && { uses_all: true as const }),
    };
    const content = JSON.stringify([rule, stated.evidence, exceptions]);
    // Changed since it was last sent, when its answer may have been lost: another brand rule.
    if (state.written !== null && state.written !== content) state.writeId = id();
    state.written = content;
    const { brand_rule_id: stored } = await requests.write({
      request_id: state.writeId,
      brand_rule: rule,
      evidence: stated.evidence,
      exceptions,
    });
    state.brandRuleId = stored;
  }
  const brandRuleId = state.brandRuleId;

  // One at a time: those left out change the brand rule's exceptions, which each batch checks.
  const keys = new Map(chosen.map((c) => [c.barcode, c.key]));
  const stored: { barcode: string; key: string }[] = [];
  const not: NotStored[] = [];
  let sent = 0;
  progress({ sent, of: chosen.length });
  for (const batch of batchesOf(chosen, leftOut)) {
    go();
    const { products } = await requests.store({ brand_rule_id: brandRuleId, opened, ...batch });
    for (const { barcode, outcome, why, problems } of products) {
      const key = keys.get(barcode);
      // Every other outcome left no draft, so it isn't one of those made active.
      if (key !== undefined && (outcome === 'stored' || outcome === 'again')) {
        stored.push({ barcode, key });
      } else {
        not.push({ barcode, why: problems?.join(' ') || whyNot(why ?? outcome) });
      }
    }
    sent += batch.members.length;
    progress({ sent, of: chosen.length });
  }

  // A draft of an earlier try that the owner hasn't confirmed this time isn't made active.
  go();
  const ours = new Set(stored.map((s) => s.barcode));
  const strays = (await requests.drafts(brandRuleId))
    .map((d) => d.barcode)
    .filter((b) => !ours.has(b));
  if (strays.length > 0) await requests.drop(brandRuleId, strays);

  if (stored.length === 0) {
    const stillWaiting = putAway.length;
    return { brandRuleId, active: false, covered: 0, not, putAway: 0, stillWaiting };
  }
  go();
  return activate(draftsKey(stored), not, putAway);
}

// Checking its changed products again

/** A product to check against its new list, as it was on screen (memberViews). */
export interface ToCheck {
  ruleId: string;
  title: string;
  statement: string;
  needsOpened: boolean;
  key: string;
}

export interface Checked {
  /** How many are checked against their new lists now. */
  checked: number;
  /** Those that were refused, and why. */
  not: { title: string; why: string }[];
  /**
   * The one without an answer, and why, or null when it went through them all. It can be checked all
   * the same, and the rest aren't.
   */
  stopped: { title: string; why: string } | null;
}

/**
 * Checks products against their new lists with the brand rule's evidence, one request at a time
 * (admin-review's recheck_member). One that's refused doesn't hold up the others; with no answer, it
 * stops. `ids` keeps each one's request id between tries, so one whose answer was lost is done once.
 */
export async function checkAgain(
  these: readonly ToCheck[],
  ids: Map<string, string>,
  send: (sent: {
    rule_id: string;
    request_id: string;
    confirmed: string[];
    opened: boolean;
    key: string;
    note: null;
  }) => Promise<unknown>,
  {
    id,
    progress,
    stopped,
  }: { id: () => string; progress: (p: Progress) => void; stopped: () => boolean },
): Promise<Checked> {
  const result: Checked = { checked: 0, not: [], stopped: null };
  for (const [i, one] of these.entries()) {
    if (stopped()) throw new Stopped();
    progress({ sent: i, of: these.length });
    const about = `${one.ruleId}/${one.key}`;
    const request = ids.get(about) ?? id();
    ids.set(about, request);
    try {
      await send({
        rule_id: one.ruleId,
        request_id: request,
        confirmed: [one.statement],
        opened: one.needsOpened,
        key: one.key,
        note: null,
      });
      result.checked++;
    } catch (e) {
      const why = e instanceof Error ? e.message : 'That didn’t work.';
      if (!isRefusal(e)) return { ...result, stopped: { title: one.title, why } };
      result.not.push({ title: one.title, why });
    }
  }
  return result;
}

/** A refusal leaves everything as it was; after anything else, what was done isn't known. */
const isRefusal = (e: unknown) =>
  typeof e === 'object' && e !== null && 'refused' in e && e.refused === true;

/** Why a product wasn't stored, or wasn't made active, in words. */
export function whyNot(why: string): string {
  switch (why) {
    case 'changed':
      return 'Its list changed since you looked.';
    case 'not_found':
      return 'It isn’t in our data any more.';
    case 'member':
      return 'This brand rule covers it already.';
    case 'has_rule':
      return 'It has a rule for this already.';
    case 'no_list':
      return 'We don’t have its ingredient list.';
    case 'not_at_spot':
      return 'It doesn’t have the ingredient there.';
    case 'refused':
      return 'The rules engine refused it.';
    case 'not_taken_in':
      return 'The brand rule doesn’t take it in.';
    default:
      return why in NOT_TAKEN_IN
        ? NOT_TAKEN_IN[why as keyof typeof NOT_TAKEN_IN]
        : 'It couldn’t be stored.';
  }
}
