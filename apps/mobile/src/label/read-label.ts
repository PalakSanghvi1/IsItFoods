/**
 * Sends a photo of a package's ingredient list to the Edge Function `read-label` (build plan step
 * 3.6), which has Claude read it, and reads the answer. Claude only transcribes the list: the
 * rules engine decides every verdict. Plain TypeScript with no React Native imports, so the tests
 * run it in Node.
 *
 * The phone's own OCR text isn't sent yet: on-device OCR needs a development build, and the
 * function skips its check against the OCR text without it.
 */
import { ApiError, type CallFunctionOptions } from '../api/supabase';
import { NoAiPermission, type AiPermission } from '../privacy/ai-permission';
import { lookupErrorMessage } from '../scan/messages';

/** A JPEG photo of the label, saved on the phone. */
export interface LabelPhoto {
  uri: string;
  width: number;
  height: number;
}

/**
 * - `read`: read and trusted. Nothing is saved until the shopper confirms it (confirmLabelRead).
 * - `unclear`: still in doubt after two models. The text is there, but it can't be saved.
 * - `no_list`: the photo shows no ingredient list.
 */
export type LabelReadOutcome = 'read' | 'unclear' | 'no_list';

export interface LabelRead {
  outcome: LabelReadOutcome;
  /** The ingredient list as read, or null when there's none. */
  text: string | null;
  /** The label's "may contain" warnings. */
  mayContain: string[];
  /**
   * What couldn't be read, such as "The end of the list is hidden by a fold". Claude leaves an
   * unreadable part out rather than guess, so the list may be incomplete when this isn't empty.
   */
  unreadable: string[];
  /**
   * The read to confirm with confirmLabelRead, when it can be saved for the product: it was
   * trusted, and photographed for a barcode. Null otherwise.
   */
  readId: string | null;
  /** How many more label reads the shopper has this hour, when the function said. */
  remainingThisHour: number | null;
}

export interface FunctionCaller {
  callFunction<T>(name: string, form: FormData, options?: CallFunctionOptions): Promise<T>;
}

/**
 * How a photo goes into the form. The app passes photoFile (photo-file.ts), which needs React
 * Native; the tests pass a plain Blob.
 */
export type PhotoPart = (photo: LabelPhoto) => Blob;

/** Two calls to Claude can take a while, so this waits longer than the usual 15 seconds. */
export const READ_LABEL_TIMEOUT_MS = 90_000;

const OUTCOMES: readonly LabelReadOutcome[] = ['read', 'unclear', 'no_list'];

/**
 * Has the label in the photo read. Pass the product's barcode, in any printed form, to save the
 * list for it when the read can be trusted. Claude reads the photo, so it needs the shopper's
 * permission, and sends nothing without it. Throws an ApiError when the call fails, and an Error
 * when the answer can't be read.
 */
export async function readLabel(
  api: FunctionCaller,
  photo: LabelPhoto,
  barcode: string | null | undefined,
  options: { photoPart: PhotoPart; permission: AiPermission },
): Promise<LabelRead> {
  if (!options.permission) throw new NoAiPermission();
  const form = new FormData();
  form.append('photo', options.photoPart(photo));
  const code = barcode?.trim();
  if (code) form.append('barcode', code);
  const answer = await api.callFunction<unknown>('read-label', form, {
    timeoutMs: READ_LABEL_TIMEOUT_MS,
  });
  return readLabelAnswer(answer);
}

/** Reads the function's answer. Throws if it isn't one. */
export function readLabelAnswer(value: unknown): LabelRead {
  const v = object(value, 'label read');
  const outcome = v.outcome;
  if (!OUTCOMES.includes(outcome as LabelReadOutcome)) {
    throw new Error(`Unknown label read outcome: ${String(outcome)}`);
  }
  const read = v.read == null ? null : object(v.read, 'read');
  const text =
    outcome !== 'no_list' && typeof read?.text === 'string' && read.text.trim() !== ''
      ? read.text
      : null;
  if (text === null && outcome === 'read') {
    throw new Error('Missing label text');
  }
  const quota = typeof v.quota === 'object' && v.quota !== null ? v.quota : {};
  const remaining = (quota as { remaining_this_hour?: unknown }).remaining_this_hour;
  return {
    outcome: outcome as LabelReadOutcome,
    text,
    mayContain: text !== null ? strings(read?.mayContain) : [],
    unreadable: text !== null ? strings(read?.unreadable) : [],
    readId:
      outcome === 'read' && v.can_save === true && typeof v.read_id === 'string' && v.read_id !== ''
        ? v.read_id
        : null,
    remainingThisHour:
      typeof remaining === 'number' && Number.isInteger(remaining) && remaining >= 0
        ? remaining
        : null,
  };
}

/**
 * What confirming a read did: `published`, it's the product's list for everyone now; `pending`,
 * it waits for another shopper's photo of the same list, or the owner's review, because it
 * changes the product's list (or is its first).
 */
export type ConfirmStatus = 'published' | 'pending';

export interface Confirmation {
  status: ConfirmStatus;
  /**
   * For a published list, whether it's now the one shoppers see. A newer list (say from a later
   * import) can still come first, when the photo was older.
   */
  current: boolean;
}

/** Saves a read for its product, once the shopper says the list matches the package. */
export async function confirmLabelRead(api: FunctionCaller, readId: string): Promise<Confirmation> {
  const form = new FormData();
  form.append('confirm', readId);
  const answer = object(await api.callFunction<unknown>('read-label', form), 'confirmation');
  if (answer.status !== 'published' && answer.status !== 'pending') {
    throw new Error(`Unknown confirmation status: ${String(answer.status)}`);
  }
  return {
    status: answer.status,
    current: answer.status === 'published' && answer.current !== false,
  };
}

/**
 * What to tell the shopper when saving a read fails. Saving the same read again is safe: the
 * function answers a repeat with the first answer.
 */
export function confirmErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    // The connection can drop after the server saved it, so this can't say it wasn't.
    if (error.kind === 'offline') {
      return 'No connection, so the list may not be saved. Try again when you have a signal.';
    }
    if (error.kind === 'timeout') {
      return 'No answer in time, so the list may not be saved. Try again.';
    }
    if (error.kind === 'server' && error.status === 409 && error.detail) return error.detail;
    if (error.kind === 'server' && error.status === 404) {
      return 'We couldn’t find that read to save. Take a new photo.';
    }
  }
  return 'We couldn’t save the list just now. Try again in a moment.';
}

/**
 * What to tell the shopper when a label read fails. Typing the list is always offered, since the
 * phone checks a typed list without a connection.
 */
export function readLabelErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.kind === 'limit') return error.message;
    if (error.kind === 'offline') {
      return 'No connection, so the photo can’t be read. Try again when you have a signal, or type the list instead.';
    }
    if (error.kind === 'timeout') {
      return 'The label took too long to read. Try again, or type the list instead.';
    }
    if (error.kind === 'request') {
      return 'Something went wrong sending the photo. Take another photo, or type the list instead.';
    }
    if (error.kind === 'config') return lookupErrorMessage(error);
  }
  return 'We couldn’t read the label just now. Try again, or type the list instead.';
}

/**
 * Whether sending the same photo again might work: not when the shopper is over the hourly limit,
 * or when this copy of the app couldn't send it at all.
 */
export function canRetryRead(error: unknown): boolean {
  return !(
    error instanceof ApiError &&
    (error.kind === 'limit' || error.kind === 'request' || error.kind === 'config')
  );
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((s): s is string => typeof s === 'string' && s.trim() !== '')
    : [];
}

function object(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Not a ${what}`);
  }
  return value as Record<string, unknown>;
}
