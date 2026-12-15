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
  BrandProducts,
  FoundProduct,
  LabelChanges,
  ListRow,
  Lookup,
  QueueItem,
  ReviewedWord,
  RuleRow,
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
  /** What was asked was refused and nothing was done. Anything else may have been. */
  readonly refused: boolean;
  readonly signedOut: boolean;
  /** The database doesn't have the function: the page is newer than it. */
  readonly missing: boolean;

  constructor(
    message: string,
    { changed = false, refused = false, signedOut = false, missing = false } = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.changed = changed;
    this.refused = refused;
    this.signedOut = signedOut;
    this.missing = missing;
  }
}

const NO_ANSWER = 'No answer from Supabase. Check the connection and try again.';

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
    throw new ApiError(error.message, { changed: error.code === 'PT409' });
  }
  console.error(name, error.code, error.message);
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
    { changed: res.status === 409, refused: res.status === 409 || res.status === 422 },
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
