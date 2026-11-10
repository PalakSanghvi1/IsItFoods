/** What to tell the shopper when a lookup fails. Plain TypeScript, so the tests run it in Node. */
import { ApiError } from '../api/supabase';

export function lookupErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.kind === 'offline') return 'No connection. Check your signal and try again.';
    if (error.kind === 'config') return 'This copy of the app can’t reach our server.';
  }
  return 'Something went wrong looking that up. Try again.';
}
