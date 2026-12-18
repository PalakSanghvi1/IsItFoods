/**
 * What to tell the shopper when a call to our server fails, so each screen can show a clear state.
 * Plain TypeScript, so the tests run it in Node.
 */
import { ApiError } from '../api/supabase';

export const CONFIG_MESSAGE = 'This copy of the app can’t reach our server.';

/**
 * Whether the call failed for want of a working connection: no signal, a connection lost, or no
 * answer in time. Then what's saved on the phone still opens, and a typed list is still checked on
 * the phone, since the rules engine runs there.
 */
export function isNoConnection(error: unknown): boolean {
  return error instanceof ApiError && (error.kind === 'offline' || error.kind === 'timeout');
}

/** What to tell the shopper when looking up a barcode fails. */
export function lookupErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.kind === 'offline') return 'No connection. Check your signal and try again.';
    if (error.kind === 'timeout') return 'No answer in time. Check your signal and try again.';
    if (error.kind === 'config') return CONFIG_MESSAGE;
  }
  return 'Something went wrong looking that up. Try again.';
}

/** What to tell the shopper when a name search fails. */
export function searchErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.kind === 'offline') {
      return 'No connection, so we can’t search. Check your signal and try again.';
    }
    if (error.kind === 'timeout') {
      return 'The search took too long. Check your signal and try again.';
    }
    if (error.kind === 'config') return CONFIG_MESSAGE;
  }
  return 'Something went wrong searching. Try again.';
}

/**
 * What the result says when a product opens from the copy saved on the phone because looking it up
 * again failed. The list's own source and date stay on the result, so the shopper can see how old
 * it is.
 */
export function savedCopyNote(error: unknown): { title: string; detail: string } {
  return isNoConnection(error)
    ? {
        title: 'No connection',
        detail:
          'This is the copy saved on your phone, so a newer ingredient list may be missing. Check the package if you’re unsure.',
      }
    : {
        title: 'Couldn’t check for a newer list',
        detail: 'This is the copy saved on your phone. Try again in a moment.',
      };
}
