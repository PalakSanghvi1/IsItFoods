/**
 * The connection to Supabase: the owner's sign-in, the database functions, the admin-review
 * function and the photos, all with the publishable key and the owner's own session. What the owner
 * may do is decided by the database and the function, never here.
 */
import {
  readRelease,
  RELEASE_FORMAT,
  type ApprovalRule,
  type KnowledgeBaseRelease,
} from '@isitfoods/engine';
import { createClient, type Session } from '@supabase/supabase-js';
import type {
  BrandName,
  BrandProducts,
  BrandRuleDraft,
  BrandRuleMember,
  BrandRuleNewsPage,
  BrandRuleRow,
  FoundProduct,
  LabelChanges,
  ListRow,
  LookedAt,
  Lookup,
  ProductFacts,
  QueueItem,
  ReviewedWord,
  RuleRow,
  SentException,
  Suggestion,
} from './types.ts';

const url = import.meta.env.EXPO_PUBLIC_SUPABASE_URL.replace(/\/$/, '');
const key = import.meta.env.EXPO_PUBLIC_SUPABASE_KEY;

const supabase = createClient(url, key, {
  auth: {
    // For this tab only: closing it signs out, and a reload doesn't.
    storage: window.sessionStorage,
    persistSession: true,
    autoRefreshToken: true,
    // A session never comes from the address.
    detectSessionInUrl: false,
  },
});

/** A refusal or failure, with a message to show. `changed` means: look at it again. */
export class ApiError extends Error {
  readonly changed: boolean;
  /** What it was about isn't there any more. */
  readonly gone: boolean;
  /** What was asked was refused and nothing was done. Anything else may have been. */
  readonly refused: boolean;
  readonly signedOut: boolean;
  /** The database doesn't have the function: the page is newer than it. */
  readonly missing: boolean;
  /** The database stopped it for taking too long. */
  readonly slow: boolean;

  constructor(
    message: string,
    {
      changed = false,
      gone = false,
      refused = false,
      signedOut = false,
      missing = false,
      slow = false,
    } = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.changed = changed;
    this.gone = gone;
    this.refused = refused;
    this.signedOut = signedOut;
    this.missing = missing;
    this.slow = slow;
  }
}

const NO_ANSWER = 'No answer from Supabase. Check the connection and try again.';
const TOO_SLOW = 'That took too long, so the database stopped it. Try again in a moment.';

// Signing in

export function onSession(listener: (session: Session | null) => void): () => void {
  const { data } = supabase.auth.onAuthStateChange((_, session) => listener(session));
  return () => data.subscription.unsubscribe();
}

export async function signIn(email: string, password: string): Promise<void> {
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (!error) return;
  if (error.status === 400) throw new ApiError('That email and password don’t match an account.');
  if (error.status === 429) throw new ApiError('Too many tries. Wait a minute and try again.');
  throw new ApiError(error.status === undefined ? NO_ANSWER : error.message);
}

export async function signOut(): Promise<void> {
  // Here even when Supabase can't be reached.
  const { error } = await supabase.auth.signOut({ scope: 'local' });
  if (error) window.sessionStorage.clear();
}

export const isAdmin = () => rpc<boolean>('is_admin');

// The database's functions

async function rpc<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error, status } = await supabase.rpc(name, args);
  if (!error) return data as T;
  if (status === 0) throw new ApiError(NO_ANSWER);
  if (status === 401) throw new ApiError('Sign in again.', { signedOut: true });
  // The functions' own refusals, whose messages are written to be shown.
  if (['PT409', 'P0002', '22023', '42501'].includes(error.code)) {
    throw new ApiError(error.message, {
      changed: error.code === 'PT409',
      gone: error.code === 'P0002',
    });
  }
  console.error(name, error.code, error.message);
  // The database stops what takes longer than 8 seconds.
  if (error.code === '57014') throw new ApiError(TOO_SLOW, { slow: true });
  throw new ApiError(`That didn’t work (${error.code || status}). Try again in a moment.`, {
    missing: error.code === 'PGRST202',
  });
}

export const loadQueue = () => rpc<QueueItem[]>('admin_queue');
export const loadSuggestion = (id: string) =>
  rpc<Suggestion | null>('admin_submission', { submission: id });
export const loadRules = () => rpc<RuleRow[]>('admin_rules');
export const loadLabelChanges = () => rpc<LabelChanges>('admin_label_changes');
export const loadLists = () => rpc<ListRow[]>('admin_lists');

/** The words the owner has looked at, or null before the database has them: npm run db:push. */
export async function loadReviewedWords(): Promise<ReviewedWord[] | null> {
  try {
    return await rpc<ReviewedWord[]>('admin_reviewed_words');
  } catch (e) {
    if (e instanceof ApiError && e.missing) return null;
    throw e;
  }
}

/** The brand rules, or null before the database has their page's functions: npm run db:push. */
export async function loadBrandRules(): Promise<BrandRuleRow[] | null> {
  try {
    return await rpc<BrandRuleRow[]>('admin_brand_rules');
  } catch (e) {
    if (e instanceof ApiError && e.missing) return null;
    throw e;
  }
}

/** The published ingredient database and rules, checked as the app checks them. */
export async function loadRelease(): Promise<KnowledgeBaseRelease> {
  const answer = await rpc<{ release?: unknown }>('knowledge_base_update', {
    have: null,
    supported_format: RELEASE_FORMAT,
  });
  const { release, problems } = readRelease(answer.release);
  if (!release) {
    throw new ApiError(`The published ingredient database can’t be used: ${problems[0]}.`);
  }
  return release;
}

export const lookUp = (barcode: string) => rpc<Lookup>('lookup_product', { barcode });
/** Products whose name or brand matches, best first. */
export const searchProducts = (search: string) =>
  rpc<FoundProduct[]>('search_products', { search, max_results: 20 });

/** The products of exactly this brand, with their lists. */
export const brandProducts = (brand: string) =>
  rpc<BrandProducts>('admin_brand_products', { brand });

// Brand rules

/** How many names and makers one search answers with, at most: those with the most products. */
export const MOST_NAMES = 200;
/** The brand names in our data that have every word typed, with each one's makers. */
export async function brandNames(search: string): Promise<BrandName[]> {
  try {
    return await rpc<BrandName[]>('admin_brand_names', { search });
  } catch (e) {
    // A word on tens of thousands of packages, like "cheese", can take longer than it's given.
    if (!(e instanceof ApiError && e.slow)) throw e;
    throw new ApiError(
      'That’s on too many products to look through. Type more of the brand’s name.',
    );
  }
}

const PAGE = 200;
/** One page of the products whose brand is one of these names, in barcode order. */
export const brandRuleProducts = (names: readonly string[], after: string | null) =>
  rpc<{ products: ProductFacts[]; next: string | null }>('admin_brand_rule_products', {
    brand_names: names,
    after_barcode: after,
    max_rows: PAGE,
  });
/** One page of a brand rule's products, in barcode order. */
export const brandRuleMembers = (id: string, after: string | null) =>
  rpc<{ members: BrandRuleMember[]; next: string | null }>('admin_brand_rule_members', {
    brand_rule: id,
    after_barcode: after,
    max_rows: PAGE,
  });
/**
 * One page of what a brand rule has for the owner to look at, in barcode order, without the products
 * recorded with the same `judgedWith` as not having the ingredient.
 */
export const brandRuleNews = (id: string, judgedWith: string, after: string | null) =>
  rpc<BrandRuleNewsPage>('admin_brand_rule_news', {
    brand_rule: id,
    judged_with: judgedWith,
    after_barcode: after,
    max_rows: PAGE,
  });
/** At most this many products to a request about what was looked at. */
export const MOST_LOOKED_AT = 500;
/** Records products that don't have the ingredient where the brand rule says it is. */
export const noteNotAtSpot = (id: string, judgedWith: string, products: readonly LookedAt[]) =>
  rpc<number>('admin_note_not_at_spot', { brand_rule: id, judged_with: judgedWith, products });
/**
 * Puts away products the owner didn't tick, until their list changes. `changed`: those whose list
 * isn't the one they saw, which stay.
 */
export async function putAwayProducts(
  id: string,
  products: readonly LookedAt[],
): Promise<{ changed: string[] }> {
  const changed: string[] = [];
  for (let i = 0; i < products.length; i += MOST_LOOKED_AT) {
    const answer = await rpc<{ changed: string[] }>('admin_put_away_products', {
      brand_rule: id,
      products: products.slice(i, i + MOST_LOOKED_AT),
    });
    changed.push(...answer.changed);
  }
  return { changed };
}
/** Brings back the products the owner didn't tick. */
export const showProductsAgain = (id: string) =>
  rpc<number>('admin_show_products_again', { brand_rule: id });
/** Keeps a product its brand rule wouldn't take in now, as the owner saw it. */
export const keepMember = (rule: string, factsKey: string) =>
  rpc<null>('admin_keep_member', { rule, facts_key: factsKey });
export const brandRuleDrafts = (id: string) =>
  rpc<BrandRuleDraft[]>('admin_brand_rule_drafts', {
    brand_rule: id,
    release_format: RELEASE_FORMAT,
  });
export const dropBrandRuleDrafts = (id: string, barcodes: readonly string[] | null) =>
  rpc<number>('admin_drop_brand_rule_drafts', { brand_rule: id, barcodes });
export const retireBrandRule = (id: string, note: string) =>
  rpc<{ retired: number }>('admin_retire_brand_rule', { brand_rule: id, note });
export const retireMember = (rule: string, note: string) =>
  rpc<null>('admin_retire_member', { rule, note });
export const removeException = (id: string, note: string) =>
  rpc<null>('admin_remove_brand_rule_exception', { exception_id: id, note });

export const decide = (id: string, decision: 'rejected' | 'needs_info' | 'done', note: string) =>
  rpc<null>('admin_decide', { submission: id, decision, note });
export const reopen = (id: string) =>
  rpc<{ retired: string[] }>('admin_reopen', { submission: id });
export const retireRule = (id: string, note: string) =>
  rpc<null>('admin_retire_rule', { rule: id, note });
export const publishLabel = (id: string, besideFingerprint: string | null) =>
  rpc<{ current: boolean; rules_to_recheck: number }>('admin_publish_label', {
    read_id: id,
    beside_fingerprint: besideFingerprint,
  });
export const dismissLabel = (id: string, note: string) =>
  rpc<null>('admin_dismiss_label', { read_id: id, note });
export const markListChangeSeen = (id: string) =>
  rpc<null>('admin_mark_list_change_seen', { change: id });
export const reviewWord = (key: string, word: string, note: string) =>
  rpc<null>('admin_review_word', { word_key: key, word, note: note === '' ? null : note });
export const unreviewWord = (review: string) => rpc<null>('admin_unreview_word', { review });

// The admin-review function

/** What each way to make a rule count sends, besides the rule. */
export interface SentApproval {
  request_id: string;
  evidence: { kind: string | null; date: string; own: { link: string; note: string } | null };
  confirmed: string[];
  opened: boolean;
  key: string;
  note: string | null;
}

async function review<T>(body: Record<string, unknown>): Promise<T> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new ApiError('Sign in again.', { signedOut: true });
  let res: Response;
  try {
    res = await fetch(`${url}/functions/v1/admin-review`, {
      method: 'POST',
      headers: {
        apikey: key,
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  } catch {
    throw new ApiError(NO_ANSWER);
  }
  let answer: unknown = null;
  try {
    answer = await res.json();
  } catch {
    // A gateway's error page: said by its status.
  }
  // Without its answer, whether it was done isn't known. Sending it again tells.
  if (res.ok && answer === null) throw new ApiError(NO_ANSWER);
  if (res.ok) return answer as T;
  if (res.status === 401) throw new ApiError('Sign in again.', { signedOut: true });
  if (res.status === 404 && (answer as { error?: unknown } | null)?.error === undefined) {
    throw new ApiError('The admin-review function isn’t deployed yet.');
  }
  const message = (answer as { message?: unknown } | null)?.message;
  throw new ApiError(
    typeof message === 'string' ? message : `That didn’t work (HTTP ${res.status}). Try again.`,
    {
      changed: res.status === 409,
      gone: res.status === 404,
      refused: res.status === 409 || res.status === 422,
    },
  );
}

export const approve = (id: string, rules: ApprovalRule[], sent: SentApproval) =>
  review<{ rule_ids: string[] }>({ action: 'approve', submission_id: id, rules, ...sent });

/** Rules for a product without a suggestion. */
export const addRule = (barcode: string, rules: ApprovalRule[], sent: SentApproval) =>
  review<{ rule_ids: string[] }>({ action: 'add_rule', barcode, rules, ...sent });

/** Sends phones the rules that are active now. Refused when they, or the release, aren't these. */
export const publishRules = (sent: { request_id: string; based_on: string; version: string }) =>
  review<{ status: string; version: string; rules: number }>({ action: 'publish_rules', ...sent });

export const recheckRule = (id: string, barcode: string, sent: SentApproval) =>
  review<{ status: string }>({ action: 'recheck_rule', rule_id: id, barcode, ...sent });

/** A brand rule, stored as a draft until its products are approved (activateMembers). */
export const writeBrandRule = (sent: {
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
  evidence: { kind: string; date: string; link: string | null; note: string | null };
  exceptions: SentException[];
}) =>
  review<{ status: string; brand_rule_id: string; repeat: boolean }>({
    action: 'write_brand_rule',
    ...sent,
  });

/** A batch of a brand rule's products, stored as drafts, each as the owner saw it (memberKey). */
export const storeMembers = (sent: {
  brand_rule_id: string;
  members: { barcode: string; key: string }[];
  confirmed: string[];
  opened: boolean;
  left_out: string[];
}) =>
  review<{
    products: { barcode: string; outcome: string; why?: string; problems?: string[] }[];
  }>({
    action: 'store_members',
    ...sent,
  });

/** Makes a brand rule's drafts count, all together. `drafts` is the engine's draftsKey. */
export const activateMembers = (sent: {
  brand_rule_id: string;
  request_id: string;
  drafts: string;
  note: string | null;
}) =>
  review<{ rule_ids: string[]; refused: { barcode: string; why: string }[] }>({
    action: 'activate_members',
    ...sent,
  });

/** An exception for a brand rule in use, which retires the products it names (`retire`). */
export const addException = (sent: {
  brand_rule_id: string;
  request_id: string;
  exception: SentException;
  retire: string[];
  note: string | null;
}) => review<{ retired: string[] }>({ action: 'add_exception', ...sent });

/** Checks a brand rule's product against its changed list, with the brand rule's evidence. */
export const recheckMember = (sent: {
  rule_id: string;
  request_id: string;
  confirmed: string[];
  opened: boolean;
  key: string;
  note: string | null;
}) => review<{ status: string }>({ action: 'recheck_member', ...sent });

/** Runs the AI pre-check again. `skipped`: a run is going, or it's been decided. */
export const checkAgain = (id: string) =>
  review<{ outcome: 'checked' | 'failed' | 'skipped' }>({
    action: 'check_again',
    submission_id: id,
  });

// Photos

export type Bucket = 'evidence-photos' | 'label-photos';

export async function loadPhoto(bucket: Bucket, path: string): Promise<Blob> {
  const { data, error } = await supabase.storage.from(bucket).download(path);
  if (error) throw new ApiError('The photo couldn’t be loaded.');
  // Only ever shown as an image.
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(data.type)) {
    throw new ApiError('That file isn’t a photo.');
  }
  return data;
}
