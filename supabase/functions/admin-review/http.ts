/**
 * What the admin function's actions share: what they accept, and how they answer.
 */
import type { RpcResult } from '../_shared/supabase-rest.ts';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const BARCODE = /^\d{14}$/;
export const DATA_ID = /^[a-z0-9_]{1,64}$/;
export const MAX_NOTE = 2000;
export const FAILED = 'That didn’t work. Try again in a moment.';
export const OTHER_REQUEST = 'That request was for something else.';
export const CHANGED = 'Something has changed since you opened this. Look at it again.';

export type Body = Record<string, unknown>;

/** A database function's answer. Its own refusals have a message the page can show. */
export function answer(result: RpcResult): Response {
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

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isTexts(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string');
}

/** A note as the actions take it: text of a sensible length, or nothing. */
export function readNote(note: unknown): string | null | Response {
  if (note === null || note === undefined) return null;
  if (typeof note !== 'string') return bad('Send a note as text.');
  if (note.length > MAX_NOTE) return bad(`Keep the note to ${MAX_NOTE} characters.`);
  return note;
}

export function bad(message: string): Response {
  return error(400, 'bad_request', message);
}

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export function error(status: number, code: string, message: string): Response {
  return json(status, { error: code, message });
}
