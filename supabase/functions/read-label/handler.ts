/**
 * The label-reading function (build plan step 3.6). In: a label photo, the phone's own reading of
 * it (OCR text) and the product's barcode. Out: the ingredient list Claude read, whether it can be
 * trusted, and, when it can, the list stored as the product's newest one.
 *
 * Haiku reads first. Sonnet reads again when Haiku's read is in doubt: it failed, found no list,
 * said part of it was unreadable, or doesn't match the OCR text (../_shared/label-check.ts). If
 * Sonnet's read is in doubt too, the app asks for a clearer photo, and nothing is stored. Claude
 * only transcribes; the app's rules engine decides every verdict (docs/architecture.md, rule 1).
 *
 * The request is multipart/form-data with these fields:
 * - photo: the label photo, JPEG, PNG or WebP, up to MAX_PHOTO_BYTES
 * - ocr_text (optional): the phone's OCR text for the whole photo
 * - barcode (optional): the product's barcode in any printed form; without it nothing is stored
 *
 * Everything that reaches the network comes in through `deps`, so this file runs in Node for the
 * unit tests and in Deno on Supabase (index.ts).
 */
import { normalizeBarcode } from '../../../packages/engine/src/barcode.ts';
import { parseLabel } from '../../../packages/engine/src/parser/parse-label.ts';
import { labelFingerprint } from '../../../packages/engine/src/rules/fingerprint.ts';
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

export type Outcome = 'stored' | 'read' | 'unclear' | 'no_list' | 'failed';

export interface SnapshotToStore {
  barcode: string;
  raw_text: string;
  parsed: unknown;
  fingerprint: string;
  photo_path: string;
  source_date: string;
}

/** What store_label_snapshot returns. */
export interface StoredSnapshot {
  snapshot_id: string;
  product_id: string;
  new_product: boolean;
  rules_to_recheck: number;
}

/** A row of label_reads. */
export interface LabelReadLog {
  user_id: string | null;
  barcode: string | null;
  outcome: Outcome;
  snapshot_id: string | null;
  prompt_version: string;
  attempts: unknown[];
  cost_usd: number;
}

export type QuotaResult =
  { ok: true; quota: Record<string, unknown> } | { ok: false; response: Response };

export interface Deps {
  /** False until the function has a Claude API key. */
  ready: boolean;
  /** Records one label read as the signed-in shopper (use_ai_quota), or the refusal to return as it is. */
  useQuota(req: Request): Promise<QuotaResult>;
  read(model: string, photo: LabelPhoto): Promise<ReadAttempt>;
  uploadPhoto(path: string, bytes: Uint8Array, mediaType: string): Promise<void>;
  storeSnapshot(snapshot: SnapshotToStore): Promise<StoredSnapshot>;
  logRead(row: LabelReadLog): Promise<void>;
  now(): Date;
  newId(): string;
}

interface Input {
  bytes: Uint8Array;
  mediaType: MediaType;
  ocrText: string | null;
  barcode: string | null;
}

interface Attempt {
  attempt: ReadAttempt;
  check: ReadCheck;
}

export async function handleReadLabel(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== 'POST') return error(405, 'method_not_allowed', 'Send the photo with POST.');
  if (!deps.ready) return error(503, 'not_configured', "Label reading isn't set up yet.");
  const input = await readInput(req);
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

  const read = final.attempt.read;
  const fingerprint = read?.found ? labelFingerprint(read.text) : null;
  let outcome: Outcome;
  let snapshot: (StoredSnapshot & { fingerprint: string; source_date: string }) | null = null;
  let storeFailed = false;
  if (!read) outcome = 'failed';
  else if (!read.found) outcome = 'no_list';
  else if (final.check.doubts.length > 0) outcome = 'unclear';
  else if (!input.barcode) outcome = 'read';
  else {
    const sourceDate = deps.now().toISOString().slice(0, 10);
    const path = `${input.barcode}/${sourceDate}-${deps.newId()}.${EXTENSIONS[input.mediaType]}`;
    try {
      await deps.uploadPhoto(path, input.bytes, input.mediaType);
      const stored = await deps.storeSnapshot({
        barcode: input.barcode,
        raw_text: read.text,
        parsed: parseLabel(read.text),
        fingerprint: fingerprint!,
        photo_path: path,
        source_date: sourceDate,
      });
      snapshot = { ...stored, fingerprint: fingerprint!, source_date: sourceDate };
      outcome = 'stored';
    } catch (e) {
      console.error('Storing the read failed:', e);
      storeFailed = true;
      outcome = 'read';
    }
  }

  try {
    await deps.logRead({
      user_id: userIdOf(req),
      barcode: input.barcode,
      outcome,
      snapshot_id: snapshot?.snapshot_id ?? null,
      prompt_version: LABEL_PROMPT_VERSION,
      attempts: attempts.map(logEntry),
      cost_usd: Number(attempts.reduce((sum, a) => sum + a.attempt.costUsd, 0).toFixed(6)),
    });
  } catch (e) {
    console.error('Logging the read failed:', e);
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
    snapshot,
    ...(storeFailed ? { store_error: 'The list was read but not saved.' } : {}),
    prompt_version: LABEL_PROMPT_VERSION,
    quota: quota.quota,
  });
}

async function readInput(req: Request): Promise<Input | Response> {
  const multipart = 'Send the photo as multipart/form-data, in a field named "photo".';
  const tooLarge = `Send a photo of at most ${MAX_PHOTO_BYTES / 1024 / 1024} MB.`;
  const length = Number(req.headers.get('Content-Length') ?? 0);
  if (length > MAX_PHOTO_BYTES + MAX_OCR_CHARS * 4 + 64 * 1024) {
    return error(413, 'photo_too_large', tooLarge);
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return error(400, 'bad_request', multipart);
  }
  const photo = form.get('photo');
  if (!(photo instanceof Blob) || photo.size === 0) return error(400, 'bad_request', multipart);
  if (!(photo.type in EXTENSIONS)) {
    return error(415, 'unsupported_photo', 'Send the photo as a JPEG, PNG or WebP image.');
  }
  if (photo.size > MAX_PHOTO_BYTES) return error(413, 'photo_too_large', tooLarge);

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

/** The shopper's id, from the token the gateway has already checked. Only the log uses it. */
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

function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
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
