import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { labelFingerprint } from '../../../packages/engine/src/rules/fingerprint.ts';
import { HAIKU, SONNET, type ReadAttempt } from '../_shared/claude-label-reader.ts';
import type { LabelRead } from '../_shared/label-reading.ts';
import {
  handleReadLabel,
  MAX_PHOTO_BYTES,
  NotLogged,
  type ConfirmResult,
  type Deps,
  type LabelReadLog,
} from './handler.ts';

const labels = (
  JSON.parse(readFileSync('data/label-test/labels.json', 'utf8')) as {
    labels: { id: string; text: string }[];
  }
).labels;
const STRAWBERRIES = labels.find((l) => l.id === '05-dried-strawberries')!.text;
const OCR = `ORGANIC DRIED STRAWBERRIES NET WT 4 OZ ${STRAWBERRIES} Distributed by Example Foods Inc.`;
const USER = '00000000-0000-0000-0000-00000000000a';
const TOKEN = `x.${btoa(JSON.stringify({ sub: USER, role: 'authenticated' }))}.y`;
const READ_ID = '11111111-2222-4333-8444-555555555555';
const PHOTO = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]);
const PHOTO_SHA256 = createHash('sha256').update(PHOTO).digest('hex');
const SAVE_ERROR = "The list was read, but it can't be saved.";

const clean: LabelRead = {
  found: true,
  text: STRAWBERRIES,
  contains: [],
  mayContain: ['almonds', 'coconut', 'hazelnuts', 'pistachios', 'walnuts'],
  certifications: ['USDA Organic'],
  unreadable: [],
};
const folded: LabelRead = { ...clean, unreadable: ['The end of the list is hidden by a fold.'] };
const noList: LabelRead = { ...clean, found: false, text: '' };

const PUBLISHED = {
  status: 'published',
  snapshot_id: 'snap-1',
  product_id: 'prod-1',
  rules_to_recheck: 0,
  repeat: false,
};
const PENDING = { status: 'pending', repeat: false };

function attempt(model: string, read: LabelRead | null, error?: string): ReadAttempt {
  return {
    model,
    effort: 'medium',
    read,
    ...(error ? { error } : {}),
    stopReason: read ? 'end_turn' : null,
    servedBy: read ? model : null,
    usage: { input: 5000, output: 1000, thinking: 800, cacheWrite: 0, cacheRead: 0 },
    costUsd: model === HAIKU ? 0.001 : 0.014,
    seconds: 3,
  };
}

/** Deps that read with the given answers per model, and record what was uploaded and logged. */
function fakeDeps(answers: Record<string, ReadAttempt>, overrides: Partial<Deps> = {}) {
  const uploaded: { path: string; bytes: number; mediaType: string }[] = [];
  const deleted: string[] = [];
  const logged: LabelReadLog[] = [];
  const deps: Deps = {
    ready: true,
    useQuota: vi.fn(async () => ({
      ok: true as const,
      quota: { remaining_this_hour: 19 },
      spendId: 'spend-1',
    })),
    settleQuota: vi.fn(async () => {}),
    read: vi.fn(async (model: string) => answers[model] ?? attempt(model, null, 'not expected')),
    uploadPhoto: vi.fn(async (path: string, bytes: Uint8Array, mediaType: string) => {
      uploaded.push({ path, bytes: bytes.length, mediaType });
    }),
    deletePhoto: vi.fn(async (path: string) => {
      deleted.push(path);
    }),
    findRepeat: vi.fn(async () => null),
    logRead: vi.fn(async (row: LabelReadLog) => {
      logged.push(row);
      return READ_ID;
    }),
    // The fake checks the token like Supabase Auth would: only a signed-in shopper's token.
    verifyShopper: vi.fn(async (req: Request) =>
      req.headers.get('Authorization') === `Bearer ${TOKEN}` ? USER : null,
    ),
    confirmRead: vi.fn(async (): Promise<ConfirmResult> => ({ ok: true, result: PENDING })),
    now: () => new Date('2026-11-06T18:00:00Z'),
    newId: () => 'abc',
    ...overrides,
  };
  return { deps, uploaded, deleted, logged };
}

function request(fields: { photo?: Blob | string; ocr_text?: string; barcode?: string } = {}) {
  const form = new FormData();
  const photo = 'photo' in fields ? fields.photo : new Blob([PHOTO], { type: 'image/jpeg' });
  if (photo !== undefined) form.set('photo', photo);
  form.set('ocr_text', fields.ocr_text ?? OCR);
  if (fields.barcode !== undefined) form.set('barcode', fields.barcode);
  return new Request('http://localhost/functions/v1/read-label', {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}` },
    body: form,
  });
}

function confirmRequest(
  fields: Record<string, string | Blob> = { confirm: READ_ID },
  token = TOKEN,
) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return new Request('http://localhost/functions/v1/read-label', {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
}

async function body(res: Response) {
  return (await res.json()) as Record<string, unknown>;
}

describe('a read Haiku is sure of', () => {
  it('with a barcode, is kept privately with its photo until the shopper confirms it', async () => {
    const { deps, uploaded, logged } = fakeDeps({ [HAIKU]: attempt(HAIKU, clean) });
    const res = await handleReadLabel(request({ barcode: '012345678905' }), deps);
    expect(res.status).toBe(200);
    const out = await body(res);
    expect(out).toEqual({
      outcome: 'read',
      read: {
        text: STRAWBERRIES,
        contains: [],
        mayContain: clean.mayContain,
        certifications: clean.certifications,
        unreadable: [],
      },
      fingerprint: labelFingerprint(STRAWBERRIES),
      model: HAIKU,
      doubts: [],
      fallback: null,
      read_id: READ_ID,
      can_save: true,
      prompt_version: '2',
      quota: { remaining_this_hour: 19 },
    });
    expect(deps.read).toHaveBeenCalledTimes(1);
    expect(uploaded).toEqual([
      { path: '00012345678905/2026-11-06-abc.jpg', bytes: 6, mediaType: 'image/jpeg' },
    ]);
    expect(logged).toEqual([
      {
        user_id: USER,
        barcode: '00012345678905',
        outcome: 'read',
        prompt_version: '2',
        attempts: [
          expect.objectContaining({
            model: HAIKU,
            doubts: [],
            ocr: { usable: true, missing: [], extra: [] },
          }),
        ],
        cost_usd: 0.001,
        raw_text: STRAWBERRIES,
        fingerprint: labelFingerprint(STRAWBERRIES),
        photo_path: '00012345678905/2026-11-06-abc.jpg',
        photo_sha256: PHOTO_SHA256,
      },
    ]);
    expect(PHOTO_SHA256).toMatch(/^[0-9a-f]{64}$/);
    // Reading never publishes: only a confirmation can.
    expect(deps.confirmRead).not.toHaveBeenCalled();
  });

  it('keeps the SHA-256 of the photo it was sent', async () => {
    const other = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 8, 7, 6]);
    const { deps, logged } = fakeDeps({ [HAIKU]: attempt(HAIKU, clean) });
    await handleReadLabel(
      request({ photo: new Blob([other], { type: 'image/png' }), barcode: '012345678905' }),
      deps,
    );
    expect(logged[0]).toMatchObject({
      photo_path: '00012345678905/2026-11-06-abc.png',
      photo_sha256: createHash('sha256').update(other).digest('hex'),
    });
  });

  it('without a barcode, is returned but can’t be saved', async () => {
    const { deps, uploaded, logged } = fakeDeps({ [HAIKU]: attempt(HAIKU, clean) });
    const out = await body(await handleReadLabel(request(), deps));
    expect(out).toMatchObject({ outcome: 'read', read_id: null, can_save: false });
    expect(out).not.toHaveProperty('save_error');
    expect((out.read as { text: string }).text).toBe(STRAWBERRIES);
    expect(uploaded).toEqual([]);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ outcome: 'read', barcode: null });
    expect(logged[0]).not.toHaveProperty('raw_text');
    expect(logged[0]).not.toHaveProperty('photo_path');
  });

  it('without OCR text, is trusted on its own', async () => {
    const { deps } = fakeDeps({ [HAIKU]: attempt(HAIKU, clean) });
    const out = await body(
      await handleReadLabel(request({ ocr_text: '', barcode: '012345678905' }), deps),
    );
    expect(out).toMatchObject({ outcome: 'read', model: HAIKU, read_id: READ_ID, can_save: true });
  });

  it('is still returned when its photo can’t be uploaded, but can’t be saved', async () => {
    const { deps, logged } = fakeDeps(
      { [HAIKU]: attempt(HAIKU, clean) },
      { uploadPhoto: vi.fn(async () => Promise.reject(new Error('storage is down'))) },
    );
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await handleReadLabel(request({ barcode: '012345678905' }), deps);
    spy.mockRestore();
    expect(res.status).toBe(200);
    const out = await body(res);
    expect(out).toMatchObject({
      outcome: 'read',
      read_id: null,
      can_save: false,
      save_error: SAVE_ERROR,
    });
    expect((out.read as { text: string }).text).toBe(STRAWBERRIES);
    // The read is still logged, without what it would need to be saved.
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ outcome: 'read', barcode: '00012345678905' });
    expect(logged[0]).not.toHaveProperty('photo_path');
  });

  it('is still returned when the database refuses its log, but can’t be saved, and its photo is deleted', async () => {
    const { deps, uploaded, deleted } = fakeDeps(
      { [HAIKU]: attempt(HAIKU, clean) },
      { logRead: vi.fn(async () => Promise.reject(new NotLogged('23514'))) },
    );
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await handleReadLabel(request({ barcode: '012345678905' }), deps);
    spy.mockRestore();
    expect(res.status).toBe(200);
    const out = await body(res);
    expect(out).toMatchObject({
      outcome: 'read',
      read_id: null,
      can_save: false,
      save_error: SAVE_ERROR,
    });
    expect((out.read as { text: string }).text).toBe(STRAWBERRIES);
    // Nothing points to the photo, so it doesn't stay.
    expect(uploaded).toHaveLength(1);
    expect(deleted).toEqual([uploaded[0]!.path]);
  });

  it('keeps the photo when the log’s answer was lost, as the row may be stored: the clean-up decides', async () => {
    const { deps, uploaded, deleted } = fakeDeps(
      { [HAIKU]: attempt(HAIKU, clean) },
      { logRead: vi.fn(async () => Promise.reject(new Error('fetch failed'))) },
    );
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const out = await body(await handleReadLabel(request({ barcode: '012345678905' }), deps));
    spy.mockRestore();
    expect(out).toMatchObject({ read_id: null, can_save: false, save_error: SAVE_ERROR });
    expect(uploaded).toHaveLength(1);
    expect(deleted).toEqual([]);
  });

  it('is still answered when neither the log nor deleting the photo works', async () => {
    const { deps } = fakeDeps(
      { [HAIKU]: attempt(HAIKU, clean) },
      {
        logRead: vi.fn(async () => Promise.reject(new NotLogged('23514'))),
        deletePhoto: vi.fn(async () => Promise.reject(new Error('storage is down'))),
      },
    );
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await handleReadLabel(request({ barcode: '012345678905' }), deps);
    spy.mockRestore();
    expect(res.status).toBe(200);
    expect(await body(res)).toMatchObject({ outcome: 'read', can_save: false });
  });
});

describe('the daily AI budget', () => {
  it('a read settles its use with what Haiku and Sonnet cost', async () => {
    const { deps } = fakeDeps({
      [HAIKU]: attempt(HAIKU, folded),
      [SONNET]: attempt(SONNET, clean),
    });
    await handleReadLabel(request({ barcode: '012345678905' }), deps);
    expect(deps.settleQuota).toHaveBeenCalledExactlyOnceWith('spend-1', 0.015);
  });

  it('a read Claude couldn’t do settles too, with what its tries cost', async () => {
    const { deps } = fakeDeps({
      [HAIKU]: { ...attempt(HAIKU, null, 'overloaded'), costUsd: 0 },
      [SONNET]: { ...attempt(SONNET, null, 'overloaded'), costUsd: 0 },
    });
    const res = await handleReadLabel(request(), deps);
    expect(res.status).toBe(502);
    expect(deps.settleQuota).toHaveBeenCalledExactlyOnceWith('spend-1', 0);
  });
});

describe('a repeat photo or list the shopper sent before', () => {
  const EARLIER = '99999999-2222-4333-8444-555555555555';

  it('isn’t kept again: the answer carries the earlier read to confirm', async () => {
    const findRepeat = vi.fn(async () => EARLIER);
    const { deps, uploaded, logged } = fakeDeps({ [HAIKU]: attempt(HAIKU, clean) }, { findRepeat });
    const res = await handleReadLabel(request({ barcode: '012345678905' }), deps);
    expect(res.status).toBe(200);
    const out = await body(res);
    expect(out).toMatchObject({ outcome: 'read', read_id: EARLIER, can_save: true, repeat: true });
    expect(out).not.toHaveProperty('save_error');
    expect(findRepeat).toHaveBeenCalledWith({
      user_id: USER,
      barcode: '00012345678905',
      fingerprint: labelFingerprint(STRAWBERRIES),
      raw_text: STRAWBERRIES,
      photo_sha256: PHOTO_SHA256,
    });
    // No second photo, and the read is logged without a candidate, pointing to the earlier one.
    expect(uploaded).toHaveLength(0);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ outcome: 'read', repeat_of: EARLIER });
    expect(logged[0]).not.toHaveProperty('photo_path');
    expect(logged[0]).not.toHaveProperty('raw_text');
  });

  it('still answers with the earlier read when the log fails', async () => {
    const { deps } = fakeDeps(
      { [HAIKU]: attempt(HAIKU, clean) },
      {
        findRepeat: vi.fn(async () => EARLIER),
        logRead: vi.fn(async () => Promise.reject(new Error('database is down'))),
      },
    );
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const out = await body(await handleReadLabel(request({ barcode: '012345678905' }), deps));
    spy.mockRestore();
    expect(out).toMatchObject({ read_id: EARLIER, can_save: true, repeat: true });
  });

  it('when looking for one fails, the photo is kept as usual', async () => {
    const { deps, uploaded } = fakeDeps(
      { [HAIKU]: attempt(HAIKU, clean) },
      { findRepeat: vi.fn(async () => Promise.reject(new Error('database is down'))) },
    );
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const out = await body(await handleReadLabel(request({ barcode: '012345678905' }), deps));
    spy.mockRestore();
    expect(out).toMatchObject({ read_id: READ_ID, can_save: true });
    expect(out).not.toHaveProperty('repeat');
    expect(uploaded).toHaveLength(1);
  });

  it('isn’t looked for without a barcode, or for a read that can’t be saved', async () => {
    const findRepeat = vi.fn(async () => EARLIER);
    const noBarcode = fakeDeps({ [HAIKU]: attempt(HAIKU, clean) }, { findRepeat });
    await handleReadLabel(request(), noBarcode.deps);
    const unclear = fakeDeps(
      { [HAIKU]: attempt(HAIKU, folded), [SONNET]: attempt(SONNET, folded) },
      { findRepeat },
    );
    await handleReadLabel(request({ barcode: '012345678905' }), unclear.deps);
    expect(findRepeat).not.toHaveBeenCalled();
  });
});

describe('when Haiku is in doubt, Sonnet reads it again', () => {
  it('Haiku said part was unreadable, and Sonnet’s read can be saved', async () => {
    const { deps, uploaded, logged } = fakeDeps({
      [HAIKU]: attempt(HAIKU, folded),
      [SONNET]: attempt(SONNET, clean),
    });
    const out = await body(await handleReadLabel(request({ barcode: '012345678905' }), deps));
    expect(out).toMatchObject({
      outcome: 'read',
      model: SONNET,
      doubts: [],
      fallback: { from: HAIKU, doubts: ['unreadable'] },
      read_id: READ_ID,
      can_save: true,
    });
    expect(uploaded).toHaveLength(1);
    expect(logged[0]!.attempts.map((a) => (a as { model: string }).model)).toEqual([HAIKU, SONNET]);
    expect(logged[0]!.cost_usd).toBe(0.015);
    expect(logged[0]).toMatchObject({ raw_text: STRAWBERRIES, photo_sha256: PHOTO_SHA256 });
  });

  it('Haiku’s read doesn’t match the phone’s text', async () => {
    const shortened = {
      ...clean,
      text: STRAWBERRIES.replace(' ORGANIC APPLE JUICE CONCENTRATE,', ''),
    };
    const { deps, logged } = fakeDeps({
      [HAIKU]: attempt(HAIKU, shortened),
      [SONNET]: attempt(SONNET, clean),
    });
    const out = await body(await handleReadLabel(request({ barcode: '012345678905' }), deps));
    expect(out).toMatchObject({
      outcome: 'read',
      model: SONNET,
      fallback: { doubts: ['ocr_mismatch'] },
      can_save: true,
    });
    // What's kept is Sonnet's full list, not Haiku's short one.
    expect(logged[0]).toMatchObject({
      raw_text: STRAWBERRIES,
      fingerprint: labelFingerprint(STRAWBERRIES),
    });
  });

  it('Haiku couldn’t be reached', async () => {
    const { deps } = fakeDeps({
      [HAIKU]: attempt(HAIKU, null, 'API error 529: Overloaded'),
      [SONNET]: attempt(SONNET, clean),
    });
    const out = await body(await handleReadLabel(request({ barcode: '012345678905' }), deps));
    expect(out).toMatchObject({
      outcome: 'read',
      model: SONNET,
      fallback: { doubts: ['failed'] },
      can_save: true,
    });
  });

  it('Sonnet is in doubt too: the app asks for a clearer photo, and the read can’t be saved', async () => {
    const { deps, uploaded, logged } = fakeDeps({
      [HAIKU]: attempt(HAIKU, folded),
      [SONNET]: attempt(SONNET, folded),
    });
    const out = await body(await handleReadLabel(request({ barcode: '012345678905' }), deps));
    expect(out).toMatchObject({
      outcome: 'unclear',
      model: SONNET,
      doubts: ['unreadable'],
      read_id: null,
      can_save: false,
    });
    expect(out).not.toHaveProperty('save_error');
    expect((out.read as { unreadable: string[] }).unreadable).toEqual(folded.unreadable);
    expect(uploaded).toEqual([]);
    expect(logged[0]).toMatchObject({ outcome: 'unclear', barcode: '00012345678905' });
    expect(logged[0]).not.toHaveProperty('raw_text');
    expect(deps.confirmRead).not.toHaveBeenCalled();
  });

  it('Sonnet couldn’t be reached: Haiku’s doubtful read stands, unclear', async () => {
    const { deps, uploaded } = fakeDeps({
      [HAIKU]: attempt(HAIKU, folded),
      [SONNET]: attempt(SONNET, null, 'API error 500'),
    });
    const out = await body(await handleReadLabel(request({ barcode: '012345678905' }), deps));
    expect(out).toMatchObject({
      outcome: 'unclear',
      model: HAIKU,
      doubts: ['unreadable'],
      can_save: false,
    });
    expect(uploaded).toEqual([]);
  });

  it('neither finds an ingredient list', async () => {
    const { deps, uploaded, logged } = fakeDeps({
      [HAIKU]: attempt(HAIKU, noList),
      [SONNET]: attempt(SONNET, noList),
    });
    const out = await body(await handleReadLabel(request({ barcode: '012345678905' }), deps));
    expect(out).toMatchObject({
      outcome: 'no_list',
      doubts: ['no_list'],
      fingerprint: null,
      read_id: null,
      can_save: false,
    });
    expect(out).not.toHaveProperty('save_error');
    expect(uploaded).toEqual([]);
    expect(logged[0]).toMatchObject({ outcome: 'no_list' });
    expect(logged[0]).not.toHaveProperty('raw_text');
  });

  it('neither can be reached: HTTP 502, and the attempt is logged', async () => {
    const { deps, logged } = fakeDeps({
      [HAIKU]: attempt(HAIKU, null, 'API error 529'),
      [SONNET]: attempt(SONNET, null, 'API error 529'),
    });
    const res = await handleReadLabel(request({ barcode: '012345678905' }), deps);
    expect(res.status).toBe(502);
    expect(await body(res)).toEqual({
      error: 'read_failed',
      message: "Couldn't read the photo right now. Try again in a moment.",
    });
    expect(logged[0]).toMatchObject({ outcome: 'failed' });
  });
});

describe('confirming a read', () => {
  it.each([
    ['published', PUBLISHED],
    ['pending', PENDING],
    ['a repeat', { status: 'pending', repeat: true }],
  ])('returns the database’s answer as it is: %s', async (_, result) => {
    const { deps } = fakeDeps(
      {},
      { confirmRead: vi.fn(async (): Promise<ConfirmResult> => ({ ok: true, result })) },
    );
    const res = await handleReadLabel(confirmRequest(), deps);
    expect(res.status).toBe(200);
    expect(await body(res)).toEqual(result);
    expect(deps.confirmRead).toHaveBeenCalledWith(READ_ID, USER);
  });

  it('doesn’t call Claude or use the AI quota', async () => {
    const { deps, uploaded, logged } = fakeDeps({ [HAIKU]: attempt(HAIKU, clean) });
    const res = await handleReadLabel(confirmRequest(), deps);
    expect(res.status).toBe(200);
    expect(deps.read).not.toHaveBeenCalled();
    expect(deps.useQuota).not.toHaveBeenCalled();
    expect(uploaded).toEqual([]);
    expect(logged).toEqual([]);
  });

  it('works when label reading isn’t set up', async () => {
    const { deps } = fakeDeps({}, { ready: false });
    const res = await handleReadLabel(confirmRequest(), deps);
    expect(res.status).toBe(200);
    expect(await body(res)).toEqual(PENDING);
  });

  it.each([
    [
      'no such read, or someone else’s',
      { ok: false as const, code: 'P0002', message: 'No such read.' },
      404,
      { error: 'not_found', message: 'No such read.' },
    ],
    [
      'a read that can’t be saved',
      { ok: false as const, code: '22023', message: 'This read is too old to save.' },
      409,
      { error: 'cannot_save', message: 'This read is too old to save.' },
    ],
    [
      'any other database error',
      { ok: false as const, code: '42501', message: 'permission denied for function' },
      500,
      {
        error: 'confirm_failed',
        message: "Couldn't save the list right now. Try again in a moment.",
      },
    ],
    [
      'an error without a code',
      { ok: false as const, code: null, message: 'HTTP 502 Bad Gateway' },
      500,
      {
        error: 'confirm_failed',
        message: "Couldn't save the list right now. Try again in a moment.",
      },
    ],
  ])('%s', async (_, answer: ConfirmResult, status, expected) => {
    const { deps } = fakeDeps({}, { confirmRead: vi.fn(async () => answer) });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await handleReadLabel(confirmRequest(), deps);
    spy.mockRestore();
    expect(res.status).toBe(status);
    expect(await body(res)).toEqual(expected);
  });

  it('the database can’t be reached: HTTP 500', async () => {
    const { deps } = fakeDeps(
      {},
      { confirmRead: vi.fn(async () => Promise.reject(new Error('fetch failed'))) },
    );
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await handleReadLabel(confirmRequest(), deps);
    spy.mockRestore();
    expect(res.status).toBe(500);
    expect((await body(res)).error).toBe('confirm_failed');
  });

  it.each([
    ['an empty id', { confirm: '' }],
    ['an id that isn’t a UUID', { confirm: 'abc' }],
    ['a UUID with something after it', { confirm: `${READ_ID}x` }],
    ['an id sent as a file', { confirm: new Blob([READ_ID]) }],
  ])('%s is refused', async (_, fields) => {
    const { deps } = fakeDeps({});
    const res = await handleReadLabel(confirmRequest(fields), deps);
    expect(res.status).toBe(400);
    expect((await body(res)).error).toBe('bad_request');
    expect(deps.confirmRead).not.toHaveBeenCalled();
  });

  it('with a photo too, is refused: a request reads or confirms, not both', async () => {
    const { deps } = fakeDeps({ [HAIKU]: attempt(HAIKU, clean) });
    const res = await handleReadLabel(
      confirmRequest({
        confirm: READ_ID,
        photo: new Blob([PHOTO], { type: 'image/jpeg' }),
        barcode: '012345678905',
      }),
      deps,
    );
    expect(res.status).toBe(400);
    expect((await body(res)).error).toBe('bad_request');
    expect(deps.confirmRead).not.toHaveBeenCalled();
    expect(deps.useQuota).not.toHaveBeenCalled();
    expect(deps.read).not.toHaveBeenCalled();
  });

  it('without a signed-in shopper, or with a token Supabase Auth rejects, is refused', async () => {
    const anonKey = `x.${btoa(JSON.stringify({ role: 'anon' }))}.y`;
    // A token that decodes to the shopper but isn't one Supabase Auth issued.
    const forged = `x.${btoa(JSON.stringify({ sub: USER, role: 'authenticated' }))}.forged`;
    for (const token of ['', anonKey, forged]) {
      const { deps } = fakeDeps({});
      const res = await handleReadLabel(confirmRequest({ confirm: READ_ID }, token), deps);
      expect(res.status).toBe(401);
      expect((await body(res)).error).toBe('not_signed_in');
      expect(deps.confirmRead).not.toHaveBeenCalled();
    }
  });
});

describe('before Claude is called', () => {
  it('a refused quota goes back as it is, and Claude isn’t called', async () => {
    const refusal = JSON.stringify({
      code: 'PT429',
      message: "You've reached the limit of 20 label reads an hour. Try again in 12 minutes.",
    });
    const { deps } = fakeDeps(
      {},
      {
        useQuota: vi.fn(async () => ({
          ok: false as const,
          response: new Response(refusal, {
            status: 429,
            headers: { 'Content-Type': 'application/json' },
          }),
        })),
      },
    );
    const res = await handleReadLabel(request(), deps);
    expect(res.status).toBe(429);
    expect(await res.text()).toBe(refusal);
    expect(deps.read).not.toHaveBeenCalled();
  });

  it.each([
    ['no photo', request({ photo: undefined }), 400, 'bad_request'],
    ['a photo that isn’t a file', request({ photo: 'hello' }), 400, 'bad_request'],
    [
      'an empty photo',
      request({ photo: new Blob([], { type: 'image/jpeg' }) }),
      400,
      'bad_request',
    ],
    [
      'a GIF',
      request({ photo: new Blob([new Uint8Array(4)], { type: 'image/gif' }) }),
      415,
      'unsupported_photo',
    ],
    [
      'a photo that’s too large',
      request({ photo: new Blob([new Uint8Array(MAX_PHOTO_BYTES + 1)], { type: 'image/jpeg' }) }),
      413,
      'photo_too_large',
    ],
    [
      'a barcode with a wrong check digit',
      request({ barcode: '012345678901' }),
      400,
      'bad_barcode',
    ],
    ['too much OCR text', request({ ocr_text: 'a'.repeat(20_001) }), 400, 'ocr_text_too_long'],
  ])('%s is refused without using the quota', async (_, req, status, code) => {
    const { deps } = fakeDeps({});
    const res = await handleReadLabel(req, deps);
    expect(res.status).toBe(status);
    expect((await body(res)).error).toBe(code);
    expect(deps.useQuota).not.toHaveBeenCalled();
  });

  it('a request that isn’t multipart is refused', async () => {
    const { deps } = fakeDeps({});
    const res = await handleReadLabel(
      new Request('http://localhost/', {
        method: 'POST',
        body: '{}',
        headers: { 'Content-Type': 'application/json' },
      }),
      deps,
    );
    expect(res.status).toBe(400);
  });

  it('only POST is allowed', async () => {
    const { deps } = fakeDeps({});
    expect((await handleReadLabel(new Request('http://localhost/'), deps)).status).toBe(405);
  });

  it('without a Claude API key, it says so', async () => {
    const { deps } = fakeDeps({}, { ready: false });
    const res = await handleReadLabel(request(), deps);
    expect(res.status).toBe(503);
    expect((await body(res)).error).toBe('not_configured');
  });
});
