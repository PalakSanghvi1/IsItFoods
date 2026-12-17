/**
 * Sends a suggested correction to the Edge Function `submit-correction` (build plan step 5.2) and
 * reads the answer. The owner reviews every suggestion; nothing changes for other shoppers until
 * then. Plain TypeScript with no React Native imports, so the tests run it in Node.
 */
import { ApiError } from '../api/supabase';
import type { FunctionCaller, LabelPhoto } from '../label/read-label';
import { NoAiPermission, type AiPermission } from '../privacy/ai-permission';
import { lookupErrorMessage } from '../scan/messages';
import type { Scope } from './form';

/** A JPEG photo of the evidence, shrunk on the phone. Usually a screenshot of the maker's reply. */
export type EvidencePhoto = LabelPhoto;

/**
 * How a photo goes into the form. The app passes photoFile (../label/photo-file.ts), which sends
 * it as an expo-file-system File; the tests pass a plain Blob.
 */
export type PhotoPart = (photo: EvidencePhoto) => Blob;

export interface Correction {
  /** Chosen once per suggestion (newRequestId), and sent again unchanged on Try again. */
  requestId: string;
  barcode: string;
  /**
   * The fingerprint of the ingredient list the form showed. The function refuses the suggestion
   * if the product's list has changed since, so it's always about the list the shopper saw.
   */
  labelFingerprint: string;
  scope: Scope;
  /** The ingredient's entry id, or null for something else about the product. */
  ingredient: string | null;
  /** The category the claim names, or null for something else. */
  comesFrom: string | null;
  link: string | null;
  note: string | null;
  photo: EvidencePhoto | null;
}

export interface Sent {
  submissionId: string;
}

/**
 * Whether Claude reads any of it for the reviewer: a photo, a note or a link. It isn't called for a
 * claim sent without evidence (supabase/functions/_shared/pre-check.ts).
 */
export function claudeReads(evidence: Pick<Correction, 'photo' | 'note' | 'link'>): boolean {
  return evidence.photo !== null || Boolean(evidence.note) || Boolean(evidence.link);
}

/**
 * Sends the suggestion. With evidence, Claude reads it, so it needs the shopper's permission, and
 * sends nothing without it. Sending the same requestId again is safe: the function answers a repeat
 * with the first. Throws an ApiError when the call fails, and an Error when the answer can't be
 * read.
 */
export async function submitCorrection(
  api: FunctionCaller,
  correction: Correction,
  options: { photoPart: PhotoPart; permission: AiPermission | null },
): Promise<Sent> {
  if (claudeReads(correction) && !options.permission) throw new NoAiPermission();
  const form = new FormData();
  form.append('request_id', correction.requestId);
  form.append('barcode', correction.barcode);
  form.append('label_fingerprint', correction.labelFingerprint);
  form.append('scope', correction.scope);
  if (correction.ingredient) form.append('ingredient', correction.ingredient);
  if (correction.comesFrom) form.append('comes_from', correction.comesFrom);
  if (correction.link) form.append('link', correction.link);
  if (correction.note) form.append('note', correction.note);
  if (correction.photo) form.append('photo', options.photoPart(correction.photo));
  const answer = await api.callFunction<unknown>('submit-correction', form, {
    // A photo on a weak signal can take a while to go up.
    timeoutMs: correction.photo ? 60_000 : 20_000,
  });
  if (
    typeof answer !== 'object' ||
    answer === null ||
    typeof (answer as { submission_id?: unknown }).submission_id !== 'string'
  ) {
    throw new Error('Not a submission');
  }
  return { submissionId: (answer as { submission_id: string }).submission_id };
}

/** A new random request id (UUID version 4). It only has to be unique among one shopper's. */
export function newRequestId(random: () => number = Math.random): string {
  const hex = Array.from({ length: 32 }, () => Math.floor(random() * 16).toString(16));
  hex[12] = '4';
  hex[16] = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  const h = hex.join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * What to tell the shopper when sending fails. A lost connection may come after the server stored
 * it, so those say so: sending again is safe.
 */
export function submitErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.kind === 'limit') return error.message;
    if (error.kind === 'offline') {
      return 'No connection, so we couldn’t tell if it was sent. Try again when you have a signal: it won’t be sent twice.';
    }
    if (error.kind === 'timeout') {
      return 'No answer in time, so we couldn’t tell if it was sent. Try again: it won’t be sent twice.';
    }
    // The function's own message for a suggestion it refused, like "Explain what you found first."
    if (
      error.kind === 'server' &&
      error.status !== undefined &&
      [400, 404, 413, 415, 422].includes(error.status) &&
      error.detail
    ) {
      return error.detail;
    }
    if (error.kind === 'config') return lookupErrorMessage(error);
  }
  return 'We couldn’t send your suggestion just now. Try again in a moment.';
}
