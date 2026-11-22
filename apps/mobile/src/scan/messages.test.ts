import { describe, expect, it } from 'vitest';

import { ApiError } from '../api/supabase';
import { isNoConnection, lookupErrorMessage, savedCopyNote, searchErrorMessage } from './messages';

const offline = new ApiError(
  'offline',
  'fetch failed: The Internet connection appears to be offline.',
);
const timeout = new ApiError('timeout', 'No whole answer within 15000 ms');
const request = new ApiError('request', 'Unsupported FormDataPart implementation');
const server = new ApiError('server', 'lookup_product failed with 500', 500);
const config = new ApiError('config', 'no URL');

describe('isNoConnection', () => {
  it('counts no signal and no answer in time, and nothing else', () => {
    expect(isNoConnection(offline)).toBe(true);
    expect(isNoConnection(timeout)).toBe(true);
    for (const error of [request, server, config, new Error('fetch failed')]) {
      expect(isNoConnection(error)).toBe(false);
    }
  });
});

describe('lookupErrorMessage', () => {
  it('says no connection only when the connection failed', () => {
    expect(lookupErrorMessage(offline)).toBe('No connection. Check your signal and try again.');
    expect(lookupErrorMessage(timeout)).toBe('No answer in time. Check your signal and try again.');
    // The 4.6 bug: expo/fetch refused the request before sending it, which isn't no connection.
    expect(lookupErrorMessage(request)).toBe('Something went wrong looking that up. Try again.');
    expect(lookupErrorMessage(server)).toBe('Something went wrong looking that up. Try again.');
    expect(lookupErrorMessage(config)).toBe('This copy of the app can’t reach our server.');
  });
});

describe('searchErrorMessage', () => {
  it('words a failed search the same way', () => {
    expect(searchErrorMessage(offline)).toBe(
      'No connection, so we can’t search. Check your signal and try again.',
    );
    expect(searchErrorMessage(timeout)).toBe(
      'The search took too long. Check your signal and try again.',
    );
    expect(searchErrorMessage(request)).toBe('Something went wrong searching. Try again.');
    expect(searchErrorMessage(config)).toBe('This copy of the app can’t reach our server.');
  });
});

describe('savedCopyNote', () => {
  it('says a result is the saved copy, and why', () => {
    expect(savedCopyNote(offline)).toEqual({
      title: 'No connection',
      detail:
        'This is the copy saved on your phone, so a newer ingredient list may be missing. Check the package if you’re unsure.',
    });
    expect(savedCopyNote(timeout).title).toBe('No connection');
    expect(savedCopyNote(server)).toEqual({
      title: 'Couldn’t check for a newer list',
      detail: 'This is the copy saved on your phone. Try again in a moment.',
    });
  });
});
