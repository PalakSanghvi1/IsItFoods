/**
 * The label-reading function (build plan step 3.6, changed in step 4.6). It does two things:
 *
 * 1. Read. In: a label photo, the phone's own reading of it (OCR text) and the product's barcode.
 *    Out: the ingredient list Claude read and whether it can be trusted. A trusted read with a
 *    barcode is kept, with its photo, as a private candidate in the label_reads log, and the
 *    answer carries its read_id. Nothing is shown to other shoppers yet: a photo of the wrong
 *    package, or a read that silently stops early, would give all of them a wrong answer.
 * 2. Confirm. The shopper checked the list against the package and tapped "This matches the
 *    package". The database (confirm_label_read) then publishes the read as the product's newest
 *    list only when it matches the list shoppers already see. Otherwise it stays pending until the
 *    owner approves it, however many shoppers' photos say the same: another shopper is only another
 *    install, so one person could be both.
 *
 * A shopper's repeat of a photo or a list they sent before isn't kept again (label_read_repeat says
 * when): the answer carries the earlier read's read_id, which they confirm as before (step 6.1b).
 * Each read reserves the most it could cost from the daily AI budget across all shoppers, and
 * settles it to what it cost once Claude has answered. A photo whose
 * read couldn't be logged is deleted at once, since nothing would point to it; the daily
 * photo-cleanup function deletes any left behind, and photos kept past their time.
 *
 * Haiku reads first. Sonnet reads again when Haiku's read is in doubt: it failed, found no list,
 * said part of it was unreadable, or doesn't match the OCR text (../_shared/label-check.ts). If
 * Sonnet's read is in doubt too, the app asks for a clearer photo, and the read can't be saved.
 * Claude only transcribes; the app's rules engine decides every verdict (docs/architecture.md,
 * rule 1).
 *
 * The request is multipart/form-data. To read a photo:
 * - photo: the label photo, JPEG, PNG or WebP, up to MAX_PHOTO_BYTES
 * - ocr_text (optional): the phone's OCR text for the whole photo
 * - barcode (optional): the product's barcode in any printed form; without it the read can't be
 *   saved
 * To confirm a read, alone, without a photo:
 * - confirm: the read_id a read answered with
 *
 * Everything that reaches the network comes in through `deps`, so this file runs in Node for the
 * unit tests and in Deno on Supabase (index.ts).
 */
import { normalizeBarcode } from '../../../packages/engine/src/barcode.ts';
import { labelFingerprint } from '../../../packages/engine/src/rules/fingerprint.ts';
import { base64 } from '../_shared/base64.ts';
import {
  HAIKU,
  SONNET,
  type LabelPhoto,
  type ReadAttempt,
} from '../_shared/claude-label-reader.ts';
import { checkRead, type ReadCheck } from '../_shared/label-check.ts';
import { LABEL_PROMPT_VERSION } from '../_shared/label-reading.ts';

/** 3.75 MiB, which is 5 MiB once base64-encoded: the most Claude takes for one image. */
export const MAX_PHOTO_BYTES = 3_932_160;
export const MAX_OCR_CHARS = 20_000;
const EXTENSIONS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' } as const;
type MediaType = keyof typeof EXTENSIONS;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MULTIPART = 'Send the photo as multipart/form-data, in a field named "photo".';
const TOO_LARGE = `Send a photo of at most ${MAX_PHOTO_BYTES / 1024 / 1024} MB.`;

/**
 * read: trusted. unclear: the app asks for a clearer photo. no_list: the photo shows no
 * ingredient list. failed: Claude couldn't be reached. (Older rows of label_reads also have
 * 'stored', from before a read had to be confirmed.)
 */
export type Outcome = 'read' | 'unclear' | 'no_list' | 'failed';

/**
 * The database refused the log's row, so nothing was stored. Any other failure to log (a lost
 * answer) may have stored it all the same.
 */
export class NotLogged extends Error {}

/**
 * A row of label_reads. A trusted read with a barcode also keeps what confirm_label_read needs
 * to publish it: the text, its fingerprint, the photo, and the photo's SHA-256, so two
 * confirmations can't come from the same photo.
 */
export interface LabelReadLog {
  user_id: string | null;
  barcode: string | null;
  outcome: Outcome;
  prompt_version: string;
  attempts: unknown[];
  cost_usd: number;
  raw_text?: string;
  fingerprint?: string;
  photo_path?: string;
  /** 64 lowercase hex digits. */
  photo_sha256?: string;
  /** For a repeat photo of a list, the earlier read it repeats; this one keeps no candidate. */
  repeat_of?: string;
}

/** The quota's answer: what's left and the use to settle once Claude has answered, or the refusal. */
export type QuotaResult =
  | { ok: true; quota: Record<string, unknown>; spendId: string | null }
  | { ok: false; response: Response };

/** What confirm_label_read answered: its JSON, or the database's error code and message. */
export type ConfirmResult =
  { ok: true; result: unknown } | { ok: false; code: string | null; message: string };

export interface Deps {
  /** False until the function has a Claude API key. Confirming doesn't need one. */
  ready: boolean;
  /**
   * Records one label read as the signed-in shopper (use_ai_quota) and reserves it from the daily
   * budget across all shoppers (reserve_ai_budget), or the refusal to return as it is.
   */
  useQuota(req: Request): Promise<QuotaResult>;
  /** Records what the reads cost (settle_ai_spend), so the budget counts that. Never throws. */
  settleQuota(spendId: string, costUsd: number): Promise<void>;
  read(model: string, photo: LabelPhoto): Promise<ReadAttempt>;
  uploadPhoto(path: string, bytes: Uint8Array, mediaType: string): Promise<void>;
  /** Removes a photo from the label-photos bucket. */
  deletePhoto(path: string): Promise<void>;
  /**
   * The shopper's earlier read of this barcode that a new photo repeats (label_read_repeat): the
   * same photo or the same list, still kept and not turned down, and still of use. Or null.
   */
  findRepeat(read: RepeatQuery): Promise<string | null>;
  /** Adds the row to label_reads, and returns its id. */
  logRead(row: LabelReadLog): Promise<string>;
  /**
   * The signed-in shopper's id, checked with Supabase Auth (GET /auth/v1/user), or null. Confirming
   * acts for the shopper with the service role, so it checks the token itself rather than only
   * trusting the gateway.
   */
  verifyShopper(req: Request): Promise<string | null>;
  /** confirm_label_read(read_id, shopper), with the service role. */
  confirmRead(readId: string, shopper: string): Promise<ConfirmResult>;
  now(): Date;
  newId(): string;
}

export interface RepeatQuery {
  user_id: string;
  barcode: string;
  fingerprint: string;
  raw_text: string;
  photo_sha256: string;
}

interface Input {
  bytes: Uint8Array<ArrayBuffer>;
  mediaType: MediaType;
  ocrText: string | null;
  barcode: string | null;
}

interface Attempt {
  attempt: ReadAttempt;
  check: ReadCheck;
}

type Candidate = Required<
  Pick<LabelReadLog, 'raw_text' | 'fingerprint' | 'photo_path' | 'photo_sha256'>
>;

export async function handleReadLabel(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== 'POST') return error(405, 'method_not_allowed', 'Send the photo with POST.');
  const form = await readForm(req);
  if (form instanceof Response) return form;
  if (form.has('confirm')) return confirm(req, form, deps);

  if (!deps.ready) return error(503, 'not_configured', "Label reading isn't set up yet.");
  const input = await readInput(form);
  if (input instanceof Response) return input;

  const quota = await deps.useQuota(req);
  if (!quota.ok) return quota.response;

  const photo: LabelPhoto = { data: base64(input.bytes), mediaType: input.mediaType };
  const attempts: Attempt[] = [];
  const readWith = async (model: string): Promise<Attempt> => {
    const attempt = await deps.read(model, photo);
    const result = { attempt, check: checkRead(attempt.read, input.ocrText) };
    attempts.push(result);
    return result;
  };

  let final = await readWith(HAIKU);
  if (final.check.doubts.length > 0) {
    const second = await readWith(SONNET);
    // If Sonnet couldn't be reached, Haiku's read stands, still in doubt.
    if (second.attempt.read || !final.attempt.read) final = second;
  }
  const costUsd = Number(attempts.reduce((sum, a) => sum + a.attempt.costUsd, 0).toFixed(6));
  if (quota.spendId !== null) await deps.settleQuota(quota.spendId, costUsd);

  const read = final.attempt.read;
  const fingerprint = read?.found ? labelFingerprint(read.text) : null;
  let outcome: Outcome;
  if (!read) outcome = 'failed';
  else if (!read.found) outcome = 'no_list';
  else if (final.check.doubts.length > 0) outcome = 'unclear';
  else outcome = 'read';

  // A trusted read with a barcode is kept with its photo, so the shopper can confirm it. It
  // stays private in the log until confirm_label_read publishes it. A repeat of a photo or a list
  // the shopper sent before keeps no second photo: they confirm the earlier read.
  const savable = outcome === 'read' && input.barcode !== null;
  const shopper = userIdOf(req);
  const photoSha256 = savable ? await sha256(input.bytes) : null;
  let candidate: Candidate | null = null;
  let repeatOf: string | null = null;
  if (savable && read && fingerprint && shopper && input.barcode && photoSha256) {
    try {
      repeatOf = await deps.findRepeat({
        user_id: shopper,
        barcode: input.barcode,
        fingerprint,
        raw_text: read.text,
        photo_sha256: photoSha256,
      });
    } catch (e) {
      // Not knowing costs a photo too many, which the daily clean-up deletes in time.
      console.error('Looking for an earlier photo of the list failed:', e);
    }
  }
  if (savable && read && fingerprint && photoSha256 && repeatOf === null) {
    const date = deps.now().toISOString().slice(0, 10);
    const path = `${input.barcode}/${date}-${deps.newId()}.${EXTENSIONS[input.mediaType]}`;
    try {
      await deps.uploadPhoto(path, input.bytes, input.mediaType);
      candidate = {
        raw_text: read.text,
        fingerprint,
        photo_path: path,
        photo_sha256: photoSha256,
      };
    } catch (e) {
      console.error('Uploading the photo failed:', e);
    }
  }

  let readId: string | null = repeatOf;
  try {
    const id = await deps.logRead({
      user_id: shopper,
      barcode: input.barcode,
      outcome,
      prompt_version: LABEL_PROMPT_VERSION,
      attempts: attempts.map(logEntry),
      cost_usd: costUsd,
      ...candidate,
      ...(repeatOf ? { repeat_of: repeatOf } : {}),
    });
    if (candidate) readId = id;
  } catch (e) {
    console.error('Logging the read failed:', e);
    // Nothing points to the photo, so nobody could confirm it or ever see it: delete it now. When
    // the row may have been stored all the same, the photo stays: the daily clean-up deletes it
    // with its read, or as one nothing points to.
    if (candidate && e instanceof NotLogged) {
      try {
        await deps.deletePhoto(candidate.photo_path);
      } catch (deleting) {
        console.error('Deleting the photo of an unlogged read failed:', deleting);
      }
    }
  }

  if (outcome === 'failed') {
    return error(502, 'read_failed', "Couldn't read the photo right now. Try again in a moment.");
  }
  return json(200, {
    outcome,
    read: read && {
      text: read.text,
      contains: read.contains,
      mayContain: read.mayContain,
      certifications: read.certifications,
      unreadable: read.unreadable,
    },
    fingerprint,
    model: final.attempt.model,
    doubts: final.check.doubts,
    fallback: attempts.length > 1 ? { from: HAIKU, doubts: attempts[0]!.check.doubts } : null,
    read_id: readId,
    can_save: readId !== null,
    ...(repeatOf ? { repeat: true } : {}),
    ...(savable && readId === null
      ? { save_error: "The list was read, but it can't be saved." }
      : {}),
    prompt_version: LABEL_PROMPT_VERSION,
    quota: quota.quota,
  });
}

/**
 * The shopper confirms that one of their reads matches the package. No call to Claude, so it
 * works without a Claude API key and doesn't use the AI quota. The database decides whether the
 * read is published or stays pending, and answers with JSON that goes back as it is:
 * { status: 'published', snapshot_id, product_id, rules_to_recheck, repeat } or
 * { status: 'pending', repeat }.
 */
async function confirm(req: Request, form: FormData, deps: Deps): Promise<Response> {
  if (form.has('photo')) {
    return error(400, 'bad_request', 'Send either a photo to read or a read to confirm, not both.');
  }
  const readId = form.get('confirm');
  if (typeof readId !== 'string' || !UUID.test(readId)) {
    return error(400, 'bad_request', 'Send the read_id to confirm in a field named "confirm".');
  }
  let shopper: string | null;
  try {
    shopper = await deps.verifyShopper(req);
  } catch (e) {
    console.error('Checking the shopper failed:', e);
    return error(500, 'confirm_failed', "Couldn't save the list right now. Try again in a moment.");
  }
  if (!shopper || !UUID.test(shopper)) {
    return error(401, 'not_signed_in', 'Sign in to save a list.');
  }

  const failed = () =>
    error(500, 'confirm_failed', "Couldn't save the list right now. Try again in a moment.");
  let answer: ConfirmResult;
  try {
    answer = await deps.confirmRead(readId, shopper);
  } catch (e) {
    console.error('Confirming the read failed:', e);
    return failed();
  }
  if (answer.ok) return json(200, answer.result);
  // P0002: no such read, or not this shopper's. 22023: the read can't be saved (not trusted, no
  // barcode, or too old), with a message the app can show.
  if (answer.code === 'P0002') return error(404, 'not_found', answer.message || 'No such read.');
  if (answer.code === '22023') return error(409, 'cannot_save', answer.message);
  console.error('Confirming the read failed:', answer.code, answer.message);
  return failed();
}

async function readForm(req: Request): Promise<FormData | Response> {
  const length = Number(req.headers.get('Content-Length') ?? 0);
  if (length > MAX_PHOTO_BYTES + MAX_OCR_CHARS * 4 + 64 * 1024) {
    return error(413, 'photo_too_large', TOO_LARGE);
  }
  try {
    return await req.formData();
  } catch {
    return error(400, 'bad_request', MULTIPART);
  }
}

async function readInput(form: FormData): Promise<Input | Response> {
  const photo = form.get('photo');
  if (!(photo instanceof Blob) || photo.size === 0) return error(400, 'bad_request', MULTIPART);
  if (!(photo.type in EXTENSIONS)) {
    return error(415, 'unsupported_photo', 'Send the photo as a JPEG, PNG or WebP image.');
  }
  if (photo.size > MAX_PHOTO_BYTES) return error(413, 'photo_too_large', TOO_LARGE);

  const ocr = form.get('ocr_text');
  if (ocr !== null && typeof ocr !== 'string') {
    return error(400, 'bad_request', 'Send ocr_text as text.');
  }
  if (ocr && ocr.length > MAX_OCR_CHARS) {
    return error(400, 'ocr_text_too_long', `Send at most ${MAX_OCR_CHARS} characters of OCR text.`);
  }

  const raw = form.get('barcode');
  let barcode: string | null = null;
  if (typeof raw === 'string' && raw.trim()) {
    barcode = normalizeBarcode(raw) ?? null;
    if (!barcode) return error(400, 'bad_barcode', "That barcode isn't valid.");
  }

  return {
    bytes: new Uint8Array(await photo.arrayBuffer()),
    mediaType: photo.type as MediaType,
    ocrText: ocr || null,
    barcode,
  };
}

/** One call to Claude, as the log keeps it. */
function logEntry({ attempt, check }: Attempt) {
  return {
    model: attempt.model,
    effort: attempt.effort,
    served_by: attempt.servedBy,
    doubts: check.doubts,
    ocr: check.ocr,
    stop_reason: attempt.stopReason,
    error: attempt.error ?? null,
    usage: attempt.usage,
    cost_usd: attempt.costUsd,
    seconds: Number(attempt.seconds.toFixed(2)),
  };
}

/**
 * The shopper's id: the `sub` claim of the token in the Authorization header. The signature isn't
 * checked here because the gateway has already verified the token before the function runs
 * (verify_jwt = true for read-label in supabase/config.toml). Confirming relies on that to know
 * whose read it is, so keep verify_jwt on.
 */
function userIdOf(req: Request): string | null {
  const token = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '');
  const payload = token?.split('.')[1];
  if (!payload) return null;
  try {
    const claims = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as {
      sub?: unknown;
    };
    return typeof claims.sub === 'string' ? claims.sub : null;
  } catch {
    return null;
  }
}

/** The SHA-256 of the bytes, as 64 lowercase hex digits. */
async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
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
