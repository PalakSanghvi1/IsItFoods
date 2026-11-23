import { describe, expect, it, vi } from 'vitest';
import { knowledgeBase } from '../../../packages/engine/src/knowledge-base/index.ts';
import type { RpcResult } from '../_shared/supabase-rest.ts';
import {
  handleSubmitCorrection,
  imageType,
  isWebLink,
  MAX_BODY_BYTES,
  MAX_PHOTO_BYTES,
  NEEDS_EVIDENCE,
  NEEDS_NOTE,
  type Deps,
  type Sources,
  type StoreArgs,
} from './handler.ts';

const USER = '00000000-0000-0000-0000-00000000000a';
const TOKEN = 'signed-in-token';
const REQUEST = '11111111-2222-4333-8444-555555555555';
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);
const STORED = { submission_id: 'sub-1', status: 'pending', direction: 'stricter', repeat: false };

/** The ingredient's sources and the diets, from the bundled ingredient database. */
function sourcesOf(id: string, ruleSources: string[][] = []): Sources | null {
  const entry = knowledgeBase.ingredients.find((i) => i.id === id);
  if (!entry) return null;
  return {
    alwaysContains: entry.alwaysContains ?? [],
    mayComeFrom: entry.mayComeFrom ?? [],
    ruleSources,
    diets: knowledgeBase.diets,
  };
}

function fakeDeps(overrides: Partial<Deps> = {}) {
  const stored: StoreArgs[] = [];
  const uploaded: { path: string; bytes: number; mediaType: string }[] = [];
  const removed: string[] = [];
  const deps: Deps = {
    // The fake checks the token like Supabase Auth would: only a signed-in shopper's token.
    verifyShopper: vi.fn(async (req: Request) =>
      req.headers.get('Authorization') === `Bearer ${TOKEN}` ? USER : null,
    ),
    loadSources: vi.fn(async (id: string) => sourcesOf(id)),
    findStored: vi.fn(async () => null),
    useQuota: vi.fn(async () => ({ ok: true as const, quota: { remaining_this_hour: 9 } })),
    uploadPhoto: vi.fn(async (path: string, bytes: Uint8Array, mediaType: string) => {
      uploaded.push({ path, bytes: bytes.length, mediaType });
    }),
    removePhoto: vi.fn(async (path: string) => {
      removed.push(path);
    }),
    storeSubmission: vi.fn(async (args: StoreArgs): Promise<RpcResult> => {
      stored.push(args);
      return { ok: true, result: { ...STORED, direction: args.direction } };
    }),
    ...overrides,
  };
  return { deps, stored, uploaded, removed };
}

type Fields = Record<string, string | Blob | (string | Blob)[]>;

function request(fields: Fields, init: { token?: string | null; method?: string } = {}) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    for (const v of Array.isArray(value) ? value : [value]) form.append(name, v);
  }
  const token = init.token === undefined ? TOKEN : init.token;
  return new Request('http://localhost/functions/v1/submit-correction', {
    method: init.method ?? 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: init.method === 'GET' ? undefined : form,
  });
}

const BASE = { request_id: REQUEST, barcode: '0 12345 67890 5', scope: 'product' };
/** A claim that can only be stricter: egg lecithin. */
const STRICTER = { ...BASE, ingredient: 'lecithin', comes_from: 'egg' };
/** A claim that could make verdicts less strict: whey from microbial rennet. */
const SAFER = { ...BASE, ingredient: 'whey', comes_from: 'fermentation_additive' };

async function answer(res: Response) {
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe('handleSubmitCorrection', () => {
  it('stores a claim that can only be stricter without evidence', async () => {
    const { deps, stored, uploaded } = fakeDeps();
    const res = await answer(await handleSubmitCorrection(request(STRICTER), deps));
    expect(res).toEqual({ status: 200, body: { ...STORED, direction: 'stricter' } });
    expect(stored).toEqual([
      {
        shopper: USER,
        request_id: REQUEST,
        barcode: '00012345678905',
        ingredient_id: 'lecithin',
        comes_from: ['egg'],
        direction: 'stricter',
        safer_for: [],
        stricter_for: ['vegetarian', 'vegan', 'jain'],
        requested_scope: 'product',
        file_path: null,
        link: null,
        note: null,
      },
    ]);
    expect(uploaded).toEqual([]);
    expect(deps.useQuota).toHaveBeenCalledOnce();
  });

  it('refuses a claim that could make a verdict less strict without evidence', async () => {
    const { deps, stored } = fakeDeps();
    const res = await answer(await handleSubmitCorrection(request({ ...SAFER, note: '  ' }), deps));
    expect(res).toEqual({
      status: 422,
      body: { error: 'needs_evidence', message: NEEDS_EVIDENCE },
    });
    expect(stored).toEqual([]);
    // A refusal doesn't use the shopper's quota.
    expect(deps.useQuota).not.toHaveBeenCalled();
  });

  it('compares the claim with active rules too', async () => {
    // Egg lecithin can only be stricter than the database's list, but not than a rule saying it
    // comes from slaughter by-products.
    const { deps } = fakeDeps({ loadSources: async (id) => sourcesOf(id, [['slaughter']]) });
    const res = await answer(await handleSubmitCorrection(request(STRICTER), deps));
    expect(res.status).toBe(422);
  });

  it('stores a safer claim with a photo, under the shopper and named by the request', async () => {
    const { deps, stored, uploaded } = fakeDeps();
    const photo = new Blob([JPEG], { type: 'image/jpeg' });
    const res = await answer(
      await handleSubmitCorrection(
        request({ ...SAFER, scope: 'brand', photo, link: ' https://example.com/reply ' }),
        deps,
      ),
    );
    expect(res.status).toBe(200);
    expect(res.body.direction).toBe('mixed');
    expect(uploaded).toEqual([
      { path: `${USER}/${REQUEST}.jpg`, bytes: JPEG.length, mediaType: 'image/jpeg' },
    ]);
    expect(stored[0]).toMatchObject({
      comes_from: ['fermentation_additive'],
      direction: 'mixed',
      requested_scope: 'brand',
      file_path: `${USER}/${REQUEST}.jpg`,
      link: 'https://example.com/reply',
      note: null,
    });
  });

  it('stores something else with the shopper’s explanation', async () => {
    const { deps, stored } = fakeDeps();
    const res = await handleSubmitCorrection(
      request({ ...BASE, ingredient: 'whey', note: 'The package says whey from yogurt.' }),
      deps,
    );
    expect(res.status).toBe(200);
    expect(stored[0]).toMatchObject({
      ingredient_id: 'whey',
      comes_from: null,
      direction: null,
      safer_for: null,
      stricter_for: null,
      note: 'The package says whey from yogurt.',
    });
    expect(deps.loadSources).not.toHaveBeenCalled();
  });

  it('needs an explanation for something else, even with a photo', async () => {
    const { deps } = fakeDeps();
    const photo = new Blob([JPEG], { type: 'image/jpeg' });
    const res = await answer(await handleSubmitCorrection(request({ ...BASE, photo }), deps));
    expect(res).toEqual({ status: 400, body: { error: 'needs_note', message: NEEDS_NOTE } });
  });

  it('answers a repeat with the first suggestion, without using the quota again', async () => {
    const first = { submission_id: 'sub-0', status: 'pending', direction: 'stricter' };
    const { deps, stored } = fakeDeps({ findStored: async () => first });
    const res = await answer(await handleSubmitCorrection(request(STRICTER), deps));
    expect(res).toEqual({ status: 200, body: { ...first, repeat: true } });
    expect(stored).toEqual([]);
    expect(deps.useQuota).not.toHaveBeenCalled();
  });

  it('returns the quota refusal as it is', async () => {
    const refusal = new Response(JSON.stringify({ message: 'Over the limit' }), { status: 429 });
    const { deps, stored } = fakeDeps({ useQuota: async () => ({ ok: false, response: refusal }) });
    const res = await handleSubmitCorrection(request(STRICTER), deps);
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ message: 'Over the limit' });
    expect(stored).toEqual([]);
  });

  it('refuses a request without a valid session, before reading it', async () => {
    const { deps } = fakeDeps();
    const res = await handleSubmitCorrection(request(STRICTER, { token: null }), deps);
    expect(res.status).toBe(401);
    expect(deps.loadSources).not.toHaveBeenCalled();
    expect((await handleSubmitCorrection(request(STRICTER, { token: 'x' }), deps)).status).toBe(
      401,
    );
  });

  it('only takes POST', async () => {
    const { deps } = fakeDeps();
    expect((await handleSubmitCorrection(request({}, { method: 'GET' }), deps)).status).toBe(405);
  });

  it('removes the photo when the database refuses the suggestion', async () => {
    const { deps, removed } = fakeDeps({
      storeSubmission: async () => ({
        ok: false,
        code: 'P0002',
        message: "We don't have that product.",
      }),
    });
    const photo = new Blob([PNG], { type: 'image/png' });
    const res = await answer(await handleSubmitCorrection(request({ ...SAFER, photo }), deps));
    expect(res).toEqual({
      status: 404,
      body: { error: 'unknown_product', message: "We don't have that product." },
    });
    expect(removed).toEqual([`${USER}/${REQUEST}.png`]);
  });

  it('keeps the photo when the database may have stored it', async () => {
    const { deps, removed } = fakeDeps({
      storeSubmission: async () => {
        throw new Error('connection reset');
      },
    });
    const photo = new Blob([JPEG], { type: 'image/jpeg' });
    const res = await handleSubmitCorrection(request({ ...SAFER, photo }), deps);
    expect(res.status).toBe(500);
    expect(removed).toEqual([]);
  });

  it('shows the database’s own message for a suggestion it refuses', async () => {
    const { deps } = fakeDeps({
      storeSubmission: async () => ({ ok: false, code: '22023', message: 'Say which products.' }),
    });
    const res = await answer(await handleSubmitCorrection(request(STRICTER), deps));
    expect(res).toEqual({
      status: 400,
      body: { error: 'bad_request', message: 'Say which products.' },
    });
  });

  it.each([
    ['an unknown ingredient', { ...STRICTER, ingredient: 'unobtanium' }, 'unknown_ingredient'],
    ['a source the ingredient can’t come from', { ...STRICTER, comes_from: 'insect' }, 'bad_claim'],
    ['a source without its ingredient', { ...BASE, comes_from: 'egg' }, 'bad_request'],
    ['a bad barcode', { ...STRICTER, barcode: '123' }, 'bad_barcode'],
    ['a missing request id', { ...STRICTER, request_id: 'x' }, 'bad_request'],
    ['an unknown scope', { ...STRICTER, scope: 'everything' }, 'bad_request'],
    ['a link that isn’t a web address', { ...SAFER, link: 'javascript:alert(1)' }, 'bad_link'],
    ['a long note', { ...SAFER, note: 'x'.repeat(2001) }, 'note_too_long'],
    ['an unknown field', { ...STRICTER, status: 'approved' }, 'bad_request'],
    ['a field sent twice', { ...STRICTER, comes_from: ['egg', 'plant'] }, 'bad_request'],
  ])('refuses %s', async (_, fields, code) => {
    const { deps, stored } = fakeDeps();
    const res = await answer(await handleSubmitCorrection(request(fields), deps));
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(code);
    expect(stored).toEqual([]);
    expect(deps.useQuota).not.toHaveBeenCalled();
  });

  it('refuses a photo that isn’t the image its type says', async () => {
    const { deps } = fakeDeps();
    const fake = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' });
    const res = await handleSubmitCorrection(request({ ...SAFER, photo: fake }), deps);
    expect(res.status).toBe(415);
    const gif = new Blob([JPEG], { type: 'image/gif' });
    expect((await handleSubmitCorrection(request({ ...SAFER, photo: gif }), deps)).status).toBe(
      415,
    );
  });

  it('refuses a photo or a body that is too large, whatever Content-Length says', async () => {
    const { deps } = fakeDeps();
    const big = new Uint8Array(MAX_PHOTO_BYTES + 1);
    big.set(JPEG);
    const tooBig = new Blob([big], { type: 'image/jpeg' });
    expect((await handleSubmitCorrection(request({ ...SAFER, photo: tooBig }), deps)).status).toBe(
      413,
    );

    // A body streamed without a Content-Length.
    const chunk = new Uint8Array(64 * 1024);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent > MAX_BODY_BYTES) controller.close();
        else {
          sent += chunk.length;
          controller.enqueue(chunk);
        }
      },
    });
    const streamed = new Request('http://localhost/functions/v1/submit-correction', {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'multipart/form-data; b=x' },
      body,
      duplex: 'half',
    } as RequestInit);
    expect((await handleSubmitCorrection(streamed, deps)).status).toBe(413);
  });
});

describe('imageType', () => {
  it('knows JPEG, PNG and WebP by their first bytes', () => {
    expect(imageType(JPEG)).toBe('image/jpeg');
    expect(imageType(PNG)).toBe('image/png');
    const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
    expect(imageType(webp)).toBe('image/webp');
    expect(imageType(new Uint8Array([0x47, 0x49, 0x46]))).toBeNull();
  });
});

describe('isWebLink', () => {
  it('takes http and https addresses with a host name', () => {
    expect(isWebLink('https://example.com/reply?id=1')).toBe(true);
    expect(isWebLink('http://example.com')).toBe(true);
    expect(isWebLink('https://localhost/x')).toBe(false);
    expect(isWebLink('ftp://example.com')).toBe(false);
    expect(isWebLink('example.com')).toBe(false);
    expect(isWebLink('https://exa mple.com')).toBe(false);
    expect(isWebLink(`https://example.com/${'x'.repeat(2000)}`)).toBe(false);
  });
});
