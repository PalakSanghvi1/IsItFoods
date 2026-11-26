/**
 * The correction function (build plan step 5.2): a shopper suggests a correction to a product's
 * result, with evidence, for the owner to review.
 *
 * A suggestion is either a claim that an ingredient on the product's list comes from one of the
 * places the ingredient database says it can ("the whey is from cheese made with microbial
 * rennet"), or something else the shopper explains in their own words. Evidence is a photo
 * (usually a screenshot of the maker's reply), a link or a note.
 *
 * The rules engine says whether a claim would make verdicts stricter or safer (claimDirection),
 * comparing it with the ingredient's list in the database and every active rule's sources for
 * it. A claim that could make any verdict less strict needs evidence; one that can only make
 * verdicts stricter doesn't. AI never decides either (CLAUDE.md, rule 1).
 *
 * The request is multipart/form-data, each field at most once:
 * - request_id: a UUID the app picks for each suggestion, so sending it again after a lost answer
 *   stores it once
 * - barcode: the product's barcode in any printed form
 * - label_fingerprint: the fingerprint of the ingredient list the shopper was shown, which must
 *   still be the product's current one
 * - scope: which products it covers: product, product_line or brand
 * - ingredient (optional): the ingredient database id it's about
 * - comes_from (optional, needs ingredient): the source category it claims
 * - link, note (optional): evidence
 * - photo (optional): evidence, JPEG, PNG or WebP, up to MAX_PHOTO_BYTES
 * Without comes_from it's something else, and the note is required.
 *
 * It answers { submission_id, status: 'pending', direction, repeat }.
 *
 * The app sends a suggestion again when the answer didn't come back, so two tries of it can run at
 * the same moment. The database settles it, whatever order their calls arrive in: use_ai_quota
 * records one use for the request id, and store_submission stores it once and answers both with
 * the same suggestion. Each try puts the photo at a path of its own, and only removes a photo that
 * nothing will ever point to.
 *
 * Then, in the background, so the shopper neither waits for Claude nor sees it fail, the
 * suggestion gets its AI pre-check for the reviewer (../_shared/pre-check.ts, step 5.3). The use of
 * the quota above pays for it. A repeat asks for it too, in case the first try died before its
 * check: the database hands a suggestion to one run at a time, twice at most.
 *
 * Everything that reaches the network comes in through `deps`, so this file runs in Node for the
 * unit tests and in Deno on Supabase (index.ts).
 */
import { normalizeBarcode } from '../../../packages/engine/src/barcode.ts';
import {
  claimDirection,
  needsEvidence,
  overallDirection,
  type DietExclusions,
  type Direction,
} from '../../../packages/engine/src/judge/sources.ts';
import type { QuotaResult, RpcResult } from '../_shared/supabase-rest.ts';

/** 3.75 MiB, which is 5 MiB once base64-encoded: the most Claude takes for one image (step 5.3). */
export const MAX_PHOTO_BYTES = 3_932_160;
export const MAX_NOTE_CHARS = 2000;
export const MAX_LINK_CHARS = 2000;
/** The whole request: the photo and the text fields, with room for the form's own lines. */
export const MAX_BODY_BYTES = MAX_PHOTO_BYTES + 64 * 1024;

const EXTENSIONS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' } as const;
type MediaType = keyof typeof EXTENSIONS;
const SCOPES = ['product', 'product_line', 'brand'] as const;
type Scope = (typeof SCOPES)[number];
const FIELDS = new Set([
  'request_id',
  'barcode',
  'label_fingerprint',
  'scope',
  'ingredient',
  'comes_from',
  'link',
  'note',
  'photo',
]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATA_ID = /^[a-z0-9_]{1,64}$/;
/** labelFingerprint's form, with room for a version prefix ("v2:…"). */
const FINGERPRINT = /^[a-z0-9:]{1,64}$/;

export const NEEDS_EVIDENCE =
  'Add evidence first: a screenshot, photo, link, or a note about what you found.';
export const NEEDS_NOTE = 'Explain what you found first.';
const TOO_LARGE = `Send a photo of at most ${MAX_PHOTO_BYTES / 1024 / 1024} MB.`;
const NOT_AN_IMAGE = 'Send the photo as a JPEG, PNG or WebP image.';
const CUT_OFF = 'That photo didn’t arrive whole. Add it again.';
const FAILED = "Couldn't send your suggestion right now. Try again in a moment.";

/** What the database knows about an ingredient's sources, and the diets that judge them. */
export interface Sources {
  alwaysContains: string[];
  mayComeFrom: string[];
  /** Each active rule's sources for the ingredient, whatever its scope. */
  ruleSources: string[][];
  diets: DietExclusions[];
}

/** store_submission's arguments. */
export interface StoreArgs {
  shopper: string;
  request_id: string;
  barcode: string;
  ingredient_id: string | null;
  comes_from: string[] | null;
  direction: Direction | null;
  safer_for: string[] | null;
  stricter_for: string[] | null;
  requested_scope: Scope;
  file_path: string | null;
  link: string | null;
  note: string | null;
  shown_fingerprint: string;
}

/** A request's stored suggestion: what stored_submission and store_submission answer. */
export interface Stored {
  submission_id: string;
  status: string;
  direction: string | null;
  /** False for the try that stored it. */
  repeat: boolean;
  /** The request's photos that no evidence points to. Not for the app. */
  unused_photos: string[];
}

export interface Deps {
  /** The signed-in shopper's id, checked with Supabase Auth, or null. */
  verifyShopper(req: Request): Promise<string | null>;
  /** The ingredient's sources and the diets, or null when the ingredient isn't in the database. */
  loadSources(ingredientId: string): Promise<Sources | null>;
  /** The shopper's suggestion with this request id, if it's already stored. */
  findStored(shopper: string, requestId: string): Promise<Stored | null>;
  /**
   * Uses one of the shopper's claim checks (use_ai_quota) and reserves it from the daily AI budget
   * across all shoppers, or the refusal to return as it is. Tries with the same request id share
   * one use.
   */
  useQuota(req: Request, requestId: string): Promise<QuotaResult>;
  /** Puts the photo in the evidence-photos bucket. Throws rather than replace one already there. */
  uploadPhoto(path: string, bytes: Uint8Array, mediaType: string): Promise<void>;
  /** Removes a photo, or does nothing when it isn't there. */
  removePhoto(path: string): Promise<void>;
  /** store_submission, with the service role. Throws only when the database can't be reached. */
  storeSubmission(args: StoreArgs): Promise<RpcResult>;
  /**
   * Starts a stored suggestion's pre-check, without waiting for it. With the AI use that pays for
   * it, the run records what it cost against that use (settle_ai_use); a repeat answered without
   * using the quota has none.
   */
  startPreCheck(submissionId: string, useId: string | null): void;
}

interface Input {
  requestId: string;
  barcode: string;
  labelFingerprint: string;
  scope: Scope;
  ingredient: string | null;
  comesFrom: string | null;
  link: string | null;
  note: string | null;
  photo: { bytes: Uint8Array<ArrayBuffer>; mediaType: MediaType } | null;
}

export async function handleSubmitCorrection(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== 'POST') return error(405, 'method_not_allowed', 'Send it with POST.');

  // Who it's from, before reading what may be a large body.
  let shopper: string | null;
  try {
    shopper = await deps.verifyShopper(req);
  } catch (e) {
    console.error('Checking the shopper failed:', e);
    return error(500, 'submit_failed', FAILED);
  }
  if (!shopper || !UUID.test(shopper)) {
    return error(401, 'not_signed_in', 'Sign in to send a suggestion.');
  }

  const form = await readForm(req);
  if (form instanceof Response) return form;
  const input = await readInput(form);
  if (input instanceof Response) return input;

  // Sent before, and the answer was lost: answer the same, without using the quota again. First,
  // so a retry gets the first answer even if the rules have changed since.
  try {
    const stored = await deps.findStored(shopper, input.requestId);
    if (stored) return await answerStored(stored, null, deps);
  } catch (e) {
    console.error('Looking for an earlier copy failed:', e);
    return error(500, 'submit_failed', FAILED);
  }

  // Stricter or safer, from the rules engine.
  let direction: ReturnType<typeof claimDirection> | null = null;
  if (input.comesFrom !== null) {
    let sources: Sources | null;
    try {
      sources = await deps.loadSources(input.ingredient!);
    } catch (e) {
      console.error('Reading the ingredient database failed:', e);
      return error(500, 'submit_failed', FAILED);
    }
    if (!sources) {
      return error(400, 'unknown_ingredient', "That ingredient isn't in our database.");
    }
    if (!sources.mayComeFrom.includes(input.comesFrom)) {
      return error(400, 'bad_claim', 'Pick one of the places the ingredient can come from.');
    }
    direction = claimDirection(sources, [input.comesFrom], sources.diets, sources.ruleSources);
  }
  const hasEvidence = input.photo !== null || input.link !== null || input.note !== null;
  if (!hasEvidence && (direction === null || needsEvidence(direction))) {
    return error(422, 'needs_evidence', NEEDS_EVIDENCE);
  }

  const quota = await deps.useQuota(req, input.requestId);
  if (!quota.ok) return quota.response;

  // A path of this try's own, so nothing another try of the request does can touch its photo.
  const path = input.photo
    ? `${shopper}/${input.requestId}/${crypto.randomUUID()}.${EXTENSIONS[input.photo.mediaType]}`
    : null;
  const ours = path === null ? [] : [path];
  if (input.photo && path) {
    try {
      await deps.uploadPhoto(path, input.photo.bytes, input.photo.mediaType);
    } catch (e) {
      console.error('Storing the photo failed:', e);
      // It may have arrived all the same.
      await removePhotos(ours, deps);
      return error(500, 'submit_failed', FAILED);
    }
  }

  const { answer, unheard } = await store(
    {
      shopper,
      request_id: input.requestId,
      barcode: input.barcode,
      ingredient_id: input.ingredient,
      comes_from: input.comesFrom === null ? null : [input.comesFrom],
      direction: direction && overallDirection(direction),
      safer_for: direction?.safer ?? null,
      stricter_for: direction?.stricter ?? null,
      requested_scope: input.scope,
      file_path: path,
      link: input.link,
      note: input.note,
      shown_fingerprint: input.labelFingerprint,
    },
    deps,
  );
  if (answer?.ok) return answerStored(answer.result as Stored, quota.useId, deps);

  // Nothing will point to this try's photo, unless a call we never heard back from is stored yet.
  // Then the photo stays, and the try that's stored in the end removes it if it's unused.
  if (!unheard) await removePhotos(ours, deps);
  // P0002: a product we don't have. 22023: something else wrong, with a message the app can show.
  if (answer?.code === 'P0002') return error(404, 'unknown_product', answer.message);
  if (answer?.code === '22023') return error(400, 'bad_request', answer.message);
  return error(500, 'submit_failed', FAILED);
}

/**
 * Stores the suggestion. When the answer to the call never came back (the connection broke, or a
 * gateway answered instead), the database may have stored it all the same, so this calls once more.
 * store_submission takes one call of a request at a time, so that usually says what became of the
 * first. If it's stored, that settles it. If it's refused, `unheard` still says that the first call
 * may have been late, and be stored after it.
 */
async function store(
  args: StoreArgs,
  deps: Deps,
): Promise<{ answer: RpcResult | null; unheard: boolean }> {
  let unheard = false;
  for (let call = 1; call <= 2; call++) {
    try {
      const answer = await deps.storeSubmission(args);
      if (answer.ok) return { answer, unheard };
      console.error('Storing the suggestion failed:', answer.code, answer.message);
      if (isDatabaseError(answer.code)) return { answer, unheard };
    } catch (e) {
      console.error('Storing the suggestion failed:', e);
    }
    unheard = true;
  }
  return { answer: null, unheard };
}

/**
 * An error Postgres raised (a SQLSTATE), which undid the whole call. Not a gateway's, PostgREST's
 * own ("PGRST003"), or a lost connection to the database (class 08).
 */
function isDatabaseError(code: string | null): boolean {
  return code !== null && /^(?!08)[0-9A-Z]{5}$/.test(code);
}

/** Answers with a stored suggestion, after clearing away the photos it doesn't use. */
async function answerStored(stored: Stored, useId: string | null, deps: Deps): Promise<Response> {
  const { unused_photos: unused, ...answer } = stored;
  startPreCheck(answer.submission_id, useId, deps);
  await removePhotos(unused, deps);
  return json(200, answer);
}

/** Removes photos nothing points to. One that can't be removed doesn't change the answer. */
async function removePhotos(paths: string[], deps: Deps) {
  for (const path of paths) {
    try {
      await deps.removePhoto(path);
    } catch (e) {
      console.error('Removing a photo failed:', e);
    }
  }
}

/** Starts the pre-check. The suggestion is stored, so nothing here may change the answer. */
function startPreCheck(submissionId: string, useId: string | null, deps: Deps) {
  try {
    deps.startPreCheck(submissionId, useId);
  } catch (e) {
    console.error('Starting the pre-check failed:', e);
  }
}

/** The form, read with a limit on the body's real size, whatever its Content-Length says. */
async function readForm(req: Request): Promise<FormData | Response> {
  const tooLarge = () => error(413, 'too_large', TOO_LARGE);
  if (Number(req.headers.get('Content-Length') ?? 0) > MAX_BODY_BYTES) return tooLarge();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (req.body) {
    const reader = req.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        return tooLarge();
      }
      chunks.push(value);
    }
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return await new Response(body, {
      headers: { 'Content-Type': req.headers.get('Content-Type') ?? '' },
    }).formData();
  } catch {
    return error(400, 'bad_request', 'Send the suggestion as multipart/form-data.');
  }
}

async function readInput(form: FormData): Promise<Input | Response> {
  const bad = (message: string) => error(400, 'bad_request', message);
  for (const name of new Set(form.keys())) {
    if (!FIELDS.has(name)) return bad(`Unknown field "${name}".`);
    if (form.getAll(name).length > 1) return bad(`Send "${name}" once.`);
  }
  const text = (name: string): string | null | Response => {
    const value = form.get(name);
    if (value === null) return null;
    if (typeof value !== 'string') return bad(`Send "${name}" as text.`);
    const trimmed = value.trim();
    return trimmed === '' ? null : trimmed;
  };

  const requestId = text('request_id');
  if (requestId instanceof Response) return requestId;
  if (!requestId || !UUID.test(requestId)) return bad('Send a request_id with each suggestion.');

  const rawBarcode = text('barcode');
  if (rawBarcode instanceof Response) return rawBarcode;
  const barcode = rawBarcode ? normalizeBarcode(rawBarcode) : undefined;
  if (!barcode) return error(400, 'bad_barcode', "That barcode isn't valid.");

  const labelFingerprint = text('label_fingerprint');
  if (labelFingerprint instanceof Response) return labelFingerprint;
  if (!labelFingerprint || !FINGERPRINT.test(labelFingerprint)) {
    return bad('Send the fingerprint of the ingredient list the shopper was shown.');
  }

  const scope = text('scope');
  if (scope instanceof Response) return scope;
  if (!SCOPES.includes(scope as Scope)) return bad('Say which products the claim covers.');

  const ingredient = text('ingredient');
  if (ingredient instanceof Response) return ingredient;
  if (ingredient !== null && !DATA_ID.test(ingredient)) return bad('Unknown ingredient.');
  const comesFrom = text('comes_from');
  if (comesFrom instanceof Response) return comesFrom;
  if (comesFrom !== null && (!DATA_ID.test(comesFrom) || ingredient === null)) {
    return bad('Say which ingredient the claim is about.');
  }

  const link = text('link');
  if (link instanceof Response) return link;
  if (link !== null && !isWebLink(link)) {
    return error(400, 'bad_link', "That link isn't a web address. Check it, or leave it out.");
  }

  const note = text('note');
  if (note instanceof Response) return note;
  if (note !== null && note.length > MAX_NOTE_CHARS) {
    return error(400, 'note_too_long', `Keep the note to ${MAX_NOTE_CHARS} characters.`);
  }
  // Something else: the shopper's explanation is the claim.
  if (comesFrom === null && note === null) return error(400, 'needs_note', NEEDS_NOTE);

  const photo = await readPhoto(form.get('photo'));
  if (photo instanceof Response) return photo;

  return {
    requestId: requestId.toLowerCase(),
    barcode,
    labelFingerprint,
    scope: scope as Scope,
    ingredient,
    comesFrom,
    link,
    note,
    photo,
  };
}

async function readPhoto(value: ReturnType<FormData['get']>): Promise<Input['photo'] | Response> {
  if (value === null) return null;
  if (!(value instanceof Blob) || value.size === 0) {
    return error(400, 'bad_request', 'Send the photo as a file in a field named "photo".');
  }
  if (value.size > MAX_PHOTO_BYTES) return error(413, 'too_large', TOO_LARGE);
  const bytes = new Uint8Array(await value.arrayBuffer());
  // The bytes must be the image the type says, not just labelled as one.
  const mediaType = value.type in EXTENSIONS ? (value.type as MediaType) : null;
  if (!mediaType || imageType(bytes) !== mediaType) {
    return error(415, 'unsupported_photo', NOT_AN_IMAGE);
  }
  if (!endsWhole(bytes, mediaType)) return error(415, 'unsupported_photo', CUT_OFF);
  return { bytes, mediaType };
}

/** What kind of image the bytes start like, if any we take. */
export function imageType(bytes: Uint8Array): MediaType | null {
  const starts = (prefix: number[], at = 0) => prefix.every((b, i) => bytes[at + i] === b);
  if (starts([0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  // "RIFF", four bytes of size, "WEBP".
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
  return null;
}

/**
 * Whether the image ends the way a whole file of its type does, so a cut-off upload isn't stored
 * as evidence. The app always sends a JPEG it just encoded; this doesn't decode the image.
 */
export function endsWhole(bytes: Uint8Array, mediaType: MediaType): boolean {
  if (mediaType === 'image/jpeg') {
    // End of image (FF D9), allowing for zero padding after it.
    let end = bytes.length;
    while (end > 0 && bytes[end - 1] === 0) end--;
    return end >= 4 && bytes[end - 2] === 0xff && bytes[end - 1] === 0xd9;
  }
  if (mediaType === 'image/png') {
    // The IEND chunk: no data, its name, and its fixed checksum.
    const iend = [0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];
    const at = bytes.length - iend.length;
    return at >= 8 && iend.every((b, i) => bytes[at + i] === b);
  }
  // RIFF: the size after the first 8 bytes, which the file must hold.
  if (bytes.length < 12) return false;
  const size = (bytes[4]! | (bytes[5]! << 8) | (bytes[6]! << 16) | (bytes[7]! << 24)) >>> 0;
  return size >= 4 && size + 8 <= bytes.length;
}

/** An http or https address with a host name, like https://example.com/reply. */
export function isWebLink(link: string): boolean {
  if (link.length > MAX_LINK_CHARS || /\s/.test(link)) return false;
  try {
    const url = new URL(link);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname.includes('.');
  } catch {
    return false;
  }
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
