import { describe, expect, it, vi } from 'vitest';

import { Api, ApiError, type Session } from '../api/supabase';
import { answerNow, permissionFrom, type AiPermission } from '../privacy/ai-permission';
import {
  canRetryRead,
  confirmErrorMessage,
  confirmLabelRead,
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

/** The shopper said Claude may read what they send. */
const YES = permissionFrom(answerNow(true, new Date(NOW)))!;

/** A tiny JPEG, standing in for the photo file the app uploads (photo-file.ts). */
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
    store: { load: async () => session, save: async () => {}, clear: async () => {} },
    now: () => NOW,
  });
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** The function's answer to a trusted read with a barcode, as handler.ts builds it. */
function answer(overrides: Record<string, unknown> = {}) {
  return {
    outcome: 'read',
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
    read_id: '20000000-0000-4000-8000-000000000001',
    can_save: true,
    prompt_version: '2',
    quota: { action: 'read_label', remaining_this_hour: 19, remaining_today: 99 },
    ...overrides,
  };
}

function read(barcode?: string | null, network = fakeNetwork(() => json(answer()))) {
  return readLabel(api(network.fetch), PHOTO, barcode, { photoPart: jpeg, permission: YES });
}

describe('readLabel', () => {
  it('sends nothing until the shopper has said Claude may read it', async () => {
    const network = fakeNetwork(() => json(answer()));
    for (const said of [null, answerNow(false, new Date(NOW))]) {
      const permission = permissionFrom(said) as AiPermission;
      await expect(
        readLabel(api(network.fetch), PHOTO, null, { photoPart: jpeg, permission }),
      ).rejects.toThrow('hasn’t said Claude can read this');
    }
    expect(network.calls).toHaveLength(0);
  });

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
    const network = fakeNetwork(() => json(answer({ read_id: null, can_save: false })));
    await read(barcode, network);
    const form = network.calls[0]!.form;
    expect(form.has('barcode')).toBe(false);
    expect(form.get('photo')).toBeInstanceOf(Blob);
  });

  it('reads a trusted list that can be saved for the product, once confirmed', async () => {
    expect(await read('012345678905')).toEqual({
      outcome: 'read',
      text: LIST,
      mayContain: ['almonds', 'walnuts'],
      unreadable: [],
      readId: '20000000-0000-4000-8000-000000000001',
      remainingThisHour: 19,
    });
  });

  it('reads a trusted list that can’t be saved', async () => {
    const network = fakeNetwork(() =>
      json(
        answer({
          read_id: null,
          can_save: false,
          save_error: 'The list was read but can’t be saved.',
          quota: { remaining_this_hour: 3 },
        }),
      ),
    );
    expect(await read('012345678905', network)).toEqual({
      outcome: 'read',
      text: LIST,
      mayContain: ['almonds', 'walnuts'],
      unreadable: [],
      readId: null,
      remainingThisHour: 3,
    });
  });

  it('only offers saving when the function says it can be saved', async () => {
    const network = fakeNetwork(() => json(answer({ can_save: false })));
    expect((await read('012345678905', network)).readId).toBeNull();
  });

  it('reads a list still in doubt, with its text, as not saved', async () => {
    const network = fakeNetwork(() =>
      json(
        answer({
          outcome: 'unclear',
          read: { ...answer().read, unreadable: ['The end of the list is hidden by a fold.'] },
          doubts: ['unreadable'],
          read_id: null,
          can_save: false,
          fingerprint: 'abc123',
        }),
      ),
    );
    expect(await read('012345678905', network)).toEqual({
      outcome: 'unclear',
      text: LIST,
      mayContain: ['almonds', 'walnuts'],
      unreadable: ['The end of the list is hidden by a fold.'],
      readId: null,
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
          read_id: null,
          can_save: false,
        }),
      ),
    );
    expect(await read('012345678905', network)).toEqual({
      outcome: 'no_list',
      text: null,
      mayContain: [],
      unreadable: [],
      readId: null,
      remainingThisHour: 19,
    });
  });

  it('gets by without the quota or the may-contain list', async () => {
    const body = answer({ read_id: null, can_save: false });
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
      'No connection, so the photo can’t be read. Try again when you have a signal, or type the list instead.',
    );
  });

  it('waits up to 90 seconds for the two reads, then gives up', async () => {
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
      const result = readLabel(api(fetch), PHOTO, null, { photoPart: jpeg, permission: YES }).catch(
        (e: unknown) => e,
      );
      await vi.advanceTimersByTimeAsync(60_000);
      expect(aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(aborted).toBe(true);
      expect(await result).toMatchObject({ kind: 'timeout' });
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

  it('tells no connection, a slow read and a photo the app couldn’t send apart', () => {
    expect(readLabelErrorMessage(new ApiError('offline', 'no signal'))).toBe(
      'No connection, so the photo can’t be read. Try again when you have a signal, or type the list instead.',
    );
    expect(readLabelErrorMessage(new ApiError('timeout', 'slow'))).toBe(
      'The label took too long to read. Try again, or type the list instead.',
    );
    expect(readLabelErrorMessage(new ApiError('request', 'Unsupported FormDataPart'))).toBe(
      'Something went wrong sending the photo. Take another photo, or type the list instead.',
    );
  });

  it('falls back to a plain message for anything else', () => {
    expect(readLabelErrorMessage(new Error('boom'))).toBe(
      'We couldn’t read the label just now. Try again, or type the list instead.',
    );
  });
});

describe('canRetryRead', () => {
  it('offers sending the same photo again when the connection or the server failed', () => {
    expect(canRetryRead(new ApiError('offline', 'no signal'))).toBe(true);
    expect(canRetryRead(new ApiError('timeout', 'slow'))).toBe(true);
    expect(canRetryRead(new ApiError('server', 'failed', 500))).toBe(true);
    expect(canRetryRead(new Error('Not a label read'))).toBe(true);
  });

  it('doesn’t when the shopper is over the limit, or the app couldn’t send it', () => {
    expect(canRetryRead(new ApiError('limit', 'Over the limit', 429))).toBe(false);
    expect(canRetryRead(new ApiError('request', 'Unsupported FormDataPart'))).toBe(false);
    expect(canRetryRead(new ApiError('config', 'no URL'))).toBe(false);
  });
});

describe('confirmLabelRead', () => {
  const READ_ID = '20000000-0000-4000-8000-000000000001';

  it('asks the function to save the read, and says whether it was published', async () => {
    const network = fakeNetwork(() =>
      json({ status: 'published', snapshot_id: 's', repeat: false }),
    );
    expect(await confirmLabelRead(api(network.fetch), READ_ID)).toEqual({
      status: 'published',
      current: true,
    });
    const { url, init, form } = network.calls[0]!;
    expect(url).toBe(FUNCTION_URL);
    expect(init.method).toBe('POST');
    expect(form.get('confirm')).toBe(READ_ID);
    expect(form.has('photo')).toBe(false);
  });

  it('says when the list waits for a second photo or a review', async () => {
    const network = fakeNetwork(() => json({ status: 'pending', repeat: false }));
    expect(await confirmLabelRead(api(network.fetch), READ_ID)).toEqual({
      status: 'pending',
      current: false,
    });
  });

  it('says when a published list isn’t the one shoppers see yet', async () => {
    const network = fakeNetwork(() => json({ status: 'published', current: false, repeat: false }));
    expect((await confirmLabelRead(api(network.fetch), READ_ID)).current).toBe(false);
  });

  it('throws on an answer it can’t read', async () => {
    const network = fakeNetwork(() => json({ status: 'maybe' }));
    await expect(confirmLabelRead(api(network.fetch), READ_ID)).rejects.toThrow(
      'confirmation status',
    );
  });

  it('passes on why a read can’t be saved, and words the other failures plainly', async () => {
    const tooOld = fakeNetwork(() =>
      json(
        { error: 'cannot_save', message: 'This read is too old to save. Take a new photo.' },
        409,
      ),
    );
    const error = await confirmLabelRead(api(tooOld.fetch), READ_ID).catch((e: unknown) => e);
    expect(confirmErrorMessage(error)).toBe('This read is too old to save. Take a new photo.');
    const missing = fakeNetwork(() => json({ error: 'not_found', message: 'No such read.' }, 404));
    expect(
      confirmErrorMessage(
        await confirmLabelRead(api(missing.fetch), READ_ID).catch((e: unknown) => e),
      ),
    ).toBe('We couldn’t find that read to save. Take a new photo.');
    expect(confirmErrorMessage(new ApiError('offline', 'no signal'))).toBe(
      'No connection, so the list may not be saved. Try again when you have a signal.',
    );
    expect(confirmErrorMessage(new ApiError('timeout', 'slow'))).toBe(
      'No answer in time, so the list may not be saved. Try again.',
    );
    expect(confirmErrorMessage(new Error('boom'))).toBe(
      'We couldn’t save the list just now. Try again in a moment.',
    );
  });
});
