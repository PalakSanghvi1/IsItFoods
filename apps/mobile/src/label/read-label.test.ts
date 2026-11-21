import { describe, expect, it, vi } from 'vitest';

import { Api, ApiError, type Session } from '../api/supabase';
import {
  reactNativePhotoPart,
  readLabel,
  readLabelErrorMessage,
  type LabelPhoto,
} from './read-label';

const URL_ = 'https://project.supabase.co';
const KEY = 'sb_publishable_test';
const NOW = 1_800_000_000_000;
const FUNCTION_URL = `${URL_}/functions/v1/read-label`;
const PHOTO: LabelPhoto = { uri: 'file:///photos/label.jpg', width: 1200, height: 1600 };
const LIST = 'Organic dried strawberries, organic rice flour.';
const LIMIT = "You've reached the limit of 20 label reads an hour. Try again in 12 minutes.";

/** A tiny JPEG, standing in for the file React Native would upload. */
const jpeg = () => new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' });

interface Call {
  url: string;
  init: RequestInit;
  form: FormData;
}

/** A stand-in for the network: answers each call to the function from the handler, and records it. */
function fakeNetwork(handler: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const call = { url: String(input), init, form: init.body as FormData };
    calls.push(call);
    return handler(call);
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

/** An Api already signed in as a shopper, so every call goes straight to the function. */
function api(fetch: typeof globalThis.fetch) {
  const session: Session = {
    accessToken: 'shopper-token',
    refreshToken: 'refresh',
    expiresAt: NOW / 1000 + 3600,
  };
  return new Api({
    url: URL_,
    key: KEY,
    fetch,
    store: { load: async () => session, save: async () => {} },
    now: () => NOW,
  });
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** The function's answer, as handler.ts builds it. */
function answer(overrides: Record<string, unknown> = {}) {
  return {
    outcome: 'stored',
    read: {
      text: LIST,
      contains: [],
      mayContain: ['almonds', 'walnuts'],
      certifications: ['USDA Organic'],
      unreadable: [],
    },
    fingerprint: 'abc123',
    model: 'claude-haiku',
    doubts: [],
    fallback: null,
    snapshot: {
      snapshot_id: 'snap-1',
      product_id: 'prod-1',
      new_product: false,
      rules_to_recheck: 0,
      fingerprint: 'abc123',
      source_date: '2026-11-21',
    },
    prompt_version: '2',
    quota: { action: 'read_label', remaining_this_hour: 19, remaining_today: 99 },
    ...overrides,
  };
}

function read(barcode?: string | null, network = fakeNetwork(() => json(answer()))) {
  return readLabel(api(network.fetch), PHOTO, barcode, { photoPart: jpeg });
}

describe('readLabel', () => {
  it('posts the photo and the barcode to the function as the signed-in shopper', async () => {
    const network = fakeNetwork(() => json(answer()));
    await read('0 12345 67890 5', network);

    expect(network.calls).toHaveLength(1);
    const { url, init, form } = network.calls[0]!;
    expect(url).toBe(FUNCTION_URL);
    expect(init.method).toBe('POST');
    // No Content-Type: fetch adds it, with the form's boundary.
    expect(init.headers).toEqual({ apikey: KEY, Authorization: 'Bearer shopper-token' });
    expect(form).toBeInstanceOf(FormData);
    expect(form.get('barcode')).toBe('0 12345 67890 5');
    expect(form.has('ocr_text')).toBe(false);

    // What reaches the function, once fetch has encoded the form.
    const sent = new Request(url, init);
    expect(sent.headers.get('Content-Type')).toMatch(/^multipart\/form-data; boundary=/);
    // React Native's types give Body.formData() its own FormData, without get().
    const received = (await sent.formData()) as unknown as FormData;
    const photo = received.get('photo');
    expect(photo).toBeInstanceOf(Blob);
    expect((photo as Blob).type).toBe('image/jpeg');
    expect((photo as Blob).size).toBe(4);
    expect(received.get('barcode')).toBe('0 12345 67890 5');
  });

  it.each([undefined, null, '', '   '])('sends no barcode when given %j', async (barcode) => {
    const network = fakeNetwork(() => json(answer({ outcome: 'read', snapshot: null })));
    await read(barcode, network);
    const form = network.calls[0]!.form;
    expect(form.has('barcode')).toBe(false);
    expect(form.get('photo')).toBeInstanceOf(Blob);
  });

  it('uploads the photo as a file on the phone, the way React Native’s fetch takes it', () => {
    expect(reactNativePhotoPart(PHOTO)).toEqual({
      uri: 'file:///photos/label.jpg',
      name: 'label.jpg',
      type: 'image/jpeg',
    });
  });

  it('reads a list that was trusted and saved', async () => {
    expect(await read('012345678905')).toEqual({
      outcome: 'stored',
      text: LIST,
      mayContain: ['almonds', 'walnuts'],
      unreadable: [],
      stored: true,
      remainingThisHour: 19,
    });
  });

  it('reads a list that was trusted but not saved', async () => {
    const network = fakeNetwork(() =>
      json(
        answer({
          outcome: 'read',
          snapshot: null,
          store_error: 'The list was read but not saved.',
          quota: { remaining_this_hour: 3 },
        }),
      ),
    );
    expect(await read('012345678905', network)).toEqual({
      outcome: 'read',
      text: LIST,
      mayContain: ['almonds', 'walnuts'],
      unreadable: [],
      stored: false,
      remainingThisHour: 3,
    });
  });

  it('reads a list still in doubt, with its text, as not saved', async () => {
    const network = fakeNetwork(() =>
      json(
        answer({
          outcome: 'unclear',
          read: { ...answer().read, unreadable: ['The end of the list is hidden by a fold.'] },
          doubts: ['unreadable'],
          snapshot: null,
          fingerprint: 'abc123',
        }),
      ),
    );
    expect(await read('012345678905', network)).toEqual({
      outcome: 'unclear',
      text: LIST,
      mayContain: ['almonds', 'walnuts'],
      unreadable: ['The end of the list is hidden by a fold.'],
      stored: false,
      remainingThisHour: 19,
    });
  });

  it('reads a photo with no ingredient list', async () => {
    const network = fakeNetwork(() =>
      json(
        answer({
          outcome: 'no_list',
          read: { text: '', contains: [], mayContain: [], certifications: [], unreadable: [] },
          fingerprint: null,
          snapshot: null,
        }),
      ),
    );
    expect(await read('012345678905', network)).toEqual({
      outcome: 'no_list',
      text: null,
      mayContain: [],
      unreadable: [],
      stored: false,
      remainingThisHour: 19,
    });
  });

  it('gets by without the quota or the may-contain list', async () => {
    const body = answer({ outcome: 'read', snapshot: null });
    delete (body as { quota?: unknown }).quota;
    delete (body.read as { mayContain?: unknown }).mayContain;
    expect(
      await read(
        null,
        fakeNetwork(() => json(body)),
      ),
    ).toMatchObject({
      outcome: 'read',
      text: LIST,
      mayContain: [],
      remainingThisHour: null,
    });
  });

  it('passes on the limit message when the shopper is over the hourly limit', async () => {
    const network = fakeNetwork(() =>
      json(
        {
          code: 'PT429',
          message: LIMIT,
          details: JSON.stringify({
            action: 'read_label',
            limit: 20,
            window: 'hour',
            retry_after_seconds: 700,
          }),
          hint: null,
        },
        429,
      ),
    );
    const error = await read('012345678905', network).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ kind: 'limit', status: 429 });
    expect(readLabelErrorMessage(error)).toBe(LIMIT);
  });

  it('reports no signal as offline', async () => {
    const network = fakeNetwork(() => {
      throw new TypeError('Network request failed');
    });
    const error = await read('012345678905', network).catch((e: unknown) => e);
    expect(error).toMatchObject({ kind: 'offline' });
    expect(readLabelErrorMessage(error)).toBe(
      'No connection, or the label took too long to read. Check your signal, or type the list instead.',
    );
  });

  it('waits up to 90 seconds for the two reads, then gives up as offline', async () => {
    vi.useFakeTimers();
    try {
      let aborted = false;
      const fetch = ((_: unknown, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('aborted'));
          });
        })) as typeof globalThis.fetch;
      const result = readLabel(api(fetch), PHOTO, null, { photoPart: jpeg }).catch(
        (e: unknown) => e,
      );
      await vi.advanceTimersByTimeAsync(60_000);
      expect(aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(aborted).toBe(true);
      expect(await result).toMatchObject({ kind: 'offline' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports the function’s own errors as a failed read', async () => {
    const network = fakeNetwork(() =>
      json(
        {
          error: 'read_failed',
          message: "Couldn't read the photo right now. Try again in a moment.",
        },
        502,
      ),
    );
    const error = await read('012345678905', network).catch((e: unknown) => e);
    expect(error).toMatchObject({
      kind: 'server',
      status: 502,
      detail: "Couldn't read the photo right now. Try again in a moment.",
    });
    expect(readLabelErrorMessage(error)).toBe(
      'We couldn’t read the label just now. Try again, or type the list instead.',
    );
  });

  it.each([
    ['an unknown outcome', answer({ outcome: 'maybe' })],
    ['a failed outcome', answer({ outcome: 'failed' })],
    ['a saved list without its text', answer({ read: null })],
    ['a read list with blank text', answer({ outcome: 'read', read: { text: ' ' } })],
    ['a list instead of an answer', [answer()]],
    ['nothing', null],
  ])('throws on %s', async (_, body) => {
    const error = await read(
      '012345678905',
      fakeNetwork(() => json(body)),
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(readLabelErrorMessage(error)).toBe(
      'We couldn’t read the label just now. Try again, or type the list instead.',
    );
  });

  it('throws on an answer that isn’t JSON', async () => {
    const network = fakeNetwork(() => new Response('<html>Bad gateway</html>', { status: 200 }));
    await expect(read('012345678905', network)).rejects.toMatchObject({ kind: 'server' });
  });
});

describe('readLabelErrorMessage', () => {
  it('says when this copy of the app can’t reach the server', () => {
    expect(readLabelErrorMessage(new ApiError('config', 'no URL'))).toBe(
      'This copy of the app can’t reach our server.',
    );
  });

  it('falls back to a plain message for anything else', () => {
    expect(readLabelErrorMessage(new Error('boom'))).toBe(
      'We couldn’t read the label just now. Try again, or type the list instead.',
    );
  });
});
