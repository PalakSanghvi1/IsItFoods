import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { labelFingerprint } from '../../../packages/engine/src/rules/fingerprint.ts';
import { HAIKU, SONNET, type ReadAttempt } from '../_shared/claude-label-reader.ts';
import type { LabelRead } from '../_shared/label-reading.ts';
import {
  handleReadLabel,
  MAX_PHOTO_BYTES,
  type Deps,
  type LabelReadLog,
  type SnapshotToStore,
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

/** Deps that read with the given answers per model, and record what was stored and logged. */
function fakeDeps(answers: Record<string, ReadAttempt>, overrides: Partial<Deps> = {}) {
  const stored: SnapshotToStore[] = [];
  const uploaded: { path: string; bytes: number; mediaType: string }[] = [];
  const logged: LabelReadLog[] = [];
  const deps: Deps = {
    ready: true,
    useQuota: vi.fn(async () => ({ ok: true as const, quota: { remaining_this_hour: 19 } })),
    read: vi.fn(async (model: string) => answers[model] ?? attempt(model, null, 'not expected')),
    uploadPhoto: vi.fn(async (path: string, bytes: Uint8Array, mediaType: string) => {
      uploaded.push({ path, bytes: bytes.length, mediaType });
    }),
    storeSnapshot: vi.fn(async (s: SnapshotToStore) => {
      stored.push(s);
      return {
        snapshot_id: 'snap-1',
        product_id: 'prod-1',
        new_product: true,
        rules_to_recheck: 0,
      };
    }),
    logRead: vi.fn(async (row: LabelReadLog) => {
      logged.push(row);
    }),
    now: () => new Date('2026-11-06T18:00:00Z'),
    newId: () => 'abc',
    ...overrides,
  };
  return { deps, stored, uploaded, logged };
}

function request(fields: { photo?: Blob | string; ocr_text?: string; barcode?: string } = {}) {
  const form = new FormData();
  const photo =
    'photo' in fields
      ? fields.photo
      : new Blob([new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3])], { type: 'image/jpeg' });
  if (photo !== undefined) form.set('photo', photo);
  form.set('ocr_text', fields.ocr_text ?? OCR);
  if (fields.barcode !== undefined) form.set('barcode', fields.barcode);
  return new Request('http://localhost/functions/v1/read-label', {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}` },
    body: form,
  });
}

async function body(res: Response) {
  return (await res.json()) as Record<string, unknown>;
}

describe('a read Haiku is sure of', () => {
  it('is stored as the product’s newest list, with its photo', async () => {
    const { deps, stored, uploaded, logged } = fakeDeps({ [HAIKU]: attempt(HAIKU, clean) });
    const res = await handleReadLabel(request({ barcode: '012345678905' }), deps);
    expect(res.status).toBe(200);
    const out = await body(res);
    expect(out).toMatchObject({
      outcome: 'stored',
      model: HAIKU,
      doubts: [],
      fallback: null,
      fingerprint: labelFingerprint(STRAWBERRIES),
      snapshot: { snapshot_id: 'snap-1', source_date: '2026-11-06', rules_to_recheck: 0 },
      prompt_version: '2',
      quota: { remaining_this_hour: 19 },
    });
    expect(out.read).toEqual({
      text: STRAWBERRIES,
      contains: [],
      mayContain: clean.mayContain,
      certifications: clean.certifications,
      unreadable: [],
    });
    expect(deps.read).toHaveBeenCalledTimes(1);
    expect(uploaded).toEqual([
      { path: '00012345678905/2026-11-06-abc.jpg', bytes: 6, mediaType: 'image/jpeg' },
    ]);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      barcode: '00012345678905',
      raw_text: STRAWBERRIES,
      fingerprint: labelFingerprint(STRAWBERRIES),
      photo_path: '00012345678905/2026-11-06-abc.jpg',
      source_date: '2026-11-06',
    });
    expect((stored[0]!.parsed as { ingredients: unknown[] }).ingredients).toHaveLength(3);
    expect(logged).toEqual([
      expect.objectContaining({
        user_id: USER,
        barcode: '00012345678905',
        outcome: 'stored',
        snapshot_id: 'snap-1',
        prompt_version: '2',
        cost_usd: 0.001,
      }),
    ]);
    expect(logged[0]!.attempts).toEqual([
      expect.objectContaining({
        model: HAIKU,
        doubts: [],
        ocr: { usable: true, missing: [], extra: [] },
      }),
    ]);
  });

  it('without a barcode, is returned but not stored', async () => {
    const { deps, stored, uploaded, logged } = fakeDeps({ [HAIKU]: attempt(HAIKU, clean) });
    const out = await body(await handleReadLabel(request(), deps));
    expect(out).toMatchObject({ outcome: 'read', snapshot: null });
    expect(uploaded).toEqual([]);
    expect(stored).toEqual([]);
    expect(logged[0]).toMatchObject({ outcome: 'read', barcode: null });
  });

  it('without OCR text, is trusted on its own', async () => {
    const { deps } = fakeDeps({ [HAIKU]: attempt(HAIKU, clean) });
    const out = await body(
      await handleReadLabel(request({ ocr_text: '', barcode: '012345678905' }), deps),
    );
    expect(out).toMatchObject({ outcome: 'stored', model: HAIKU });
  });

  it('is still returned when storing it fails', async () => {
    const { deps, logged } = fakeDeps(
      { [HAIKU]: attempt(HAIKU, clean) },
      { uploadPhoto: vi.fn(async () => Promise.reject(new Error('storage is down'))) },
    );
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const out = await body(await handleReadLabel(request({ barcode: '012345678905' }), deps));
    spy.mockRestore();
    expect(out).toMatchObject({
      outcome: 'read',
      snapshot: null,
      store_error: 'The list was read but not saved.',
    });
    expect(logged[0]).toMatchObject({ outcome: 'read' });
  });
});

describe('when Haiku is in doubt, Sonnet reads it again', () => {
  it('Haiku said part was unreadable, and Sonnet’s read is stored', async () => {
    const { deps, stored, logged } = fakeDeps({
      [HAIKU]: attempt(HAIKU, folded),
      [SONNET]: attempt(SONNET, clean),
    });
    const out = await body(await handleReadLabel(request({ barcode: '012345678905' }), deps));
    expect(out).toMatchObject({
      outcome: 'stored',
      model: SONNET,
      doubts: [],
      fallback: { from: HAIKU, doubts: ['unreadable'] },
    });
    expect(stored).toHaveLength(1);
    expect(logged[0]!.attempts.map((a) => (a as { model: string }).model)).toEqual([HAIKU, SONNET]);
    expect(logged[0]!.cost_usd).toBe(0.015);
  });

  it('Haiku’s read doesn’t match the phone’s text', async () => {
    const shortened = {
      ...clean,
      text: STRAWBERRIES.replace(' ORGANIC APPLE JUICE CONCENTRATE,', ''),
    };
    const { deps } = fakeDeps({
      [HAIKU]: attempt(HAIKU, shortened),
      [SONNET]: attempt(SONNET, clean),
    });
    const out = await body(await handleReadLabel(request({ barcode: '012345678905' }), deps));
    expect(out).toMatchObject({
      outcome: 'stored',
      model: SONNET,
      fallback: { doubts: ['ocr_mismatch'] },
    });
  });

  it('Haiku couldn’t be reached', async () => {
    const { deps } = fakeDeps({
      [HAIKU]: attempt(HAIKU, null, 'API error 529: Overloaded'),
      [SONNET]: attempt(SONNET, clean),
    });
    const out = await body(await handleReadLabel(request({ barcode: '012345678905' }), deps));
    expect(out).toMatchObject({
      outcome: 'stored',
      model: SONNET,
      fallback: { doubts: ['failed'] },
    });
  });

  it('Sonnet is in doubt too: the app asks for a clearer photo, and nothing is stored', async () => {
    const { deps, stored, uploaded, logged } = fakeDeps({
      [HAIKU]: attempt(HAIKU, folded),
      [SONNET]: attempt(SONNET, folded),
    });
    const out = await body(await handleReadLabel(request({ barcode: '012345678905' }), deps));
    expect(out).toMatchObject({
      outcome: 'unclear',
      model: SONNET,
      doubts: ['unreadable'],
      snapshot: null,
    });
    expect((out.read as { unreadable: string[] }).unreadable).toEqual(folded.unreadable);
    expect(uploaded).toEqual([]);
    expect(stored).toEqual([]);
    expect(logged[0]).toMatchObject({ outcome: 'unclear', snapshot_id: null });
  });

  it('Sonnet couldn’t be reached: Haiku’s doubtful read stands, unclear', async () => {
    const { deps, stored } = fakeDeps({
      [HAIKU]: attempt(HAIKU, folded),
      [SONNET]: attempt(SONNET, null, 'API error 500'),
    });
    const out = await body(await handleReadLabel(request({ barcode: '012345678905' }), deps));
    expect(out).toMatchObject({ outcome: 'unclear', model: HAIKU, doubts: ['unreadable'] });
    expect(stored).toEqual([]);
  });

  it('neither finds an ingredient list', async () => {
    const { deps, stored } = fakeDeps({
      [HAIKU]: attempt(HAIKU, noList),
      [SONNET]: attempt(SONNET, noList),
    });
    const out = await body(await handleReadLabel(request({ barcode: '012345678905' }), deps));
    expect(out).toMatchObject({ outcome: 'no_list', doubts: ['no_list'], fingerprint: null });
    expect(stored).toEqual([]);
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

it('a failed log doesn’t fail the read', async () => {
  const { deps } = fakeDeps(
    { [HAIKU]: attempt(HAIKU, clean) },
    { logRead: vi.fn(async () => Promise.reject(new Error('database is down'))) },
  );
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  const res = await handleReadLabel(request({ barcode: '012345678905' }), deps);
  spy.mockRestore();
  expect(res.status).toBe(200);
  expect((await body(res)).outcome).toBe('stored');
});
