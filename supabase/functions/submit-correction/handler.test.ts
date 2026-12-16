import { describe, expect, it, vi } from 'vitest';
import { knowledgeBase } from '../../../packages/engine/src/knowledge-base/index.ts';
import type { RpcResult } from '../_shared/supabase-rest.ts';
import {
  endsWhole,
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
import { TINY_JPEG as JPEG, TINY_PNG as PNG } from './test-images.ts';

const USER = '00000000-0000-0000-0000-00000000000a';
const TOKEN = 'signed-in-token';
const REQUEST = '11111111-2222-4333-8444-555555555555';
const STORED = { submission_id: 'sub-1', status: 'pending', direction: 'stricter', repeat: false };
/** A suggestion an earlier try stored, as the app gets it. */
const FIRST = { submission_id: 'sub-0', status: 'pending', direction: 'stricter', repeat: true };
/** Where a try puts its photo: under the shopper and the request, named by the try. */
const photoPath = (extension: string) =>
  new RegExp(
    `^${USER}/${REQUEST}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.${extension}$`,
  );

/** The ingredient's sources and the diets, from the bundled ingredient database. */
function sourcesOf(id: string, rules: Sources['rules'] = []): Sources | null {
  const entry = knowledgeBase.ingredients.find((i) => i.id === id);
  if (!entry) return null;
  return {
    alwaysContains: entry.alwaysContains ?? [],
    mayComeFrom: entry.mayComeFrom ?? [],
    rules,
    diets: knowledgeBase.diets,
  };
}

function fakeDeps(overrides: Partial<Deps> = {}) {
  const stored: StoreArgs[] = [];
  const uploaded: { path: string; bytes: number; mediaType: string }[] = [];
  const removed: string[] = [];
  const preChecked: string[] = [];
  const deps: Deps = {
    // The fake checks the token like Supabase Auth would: only a signed-in shopper's token.
    verifyShopper: vi.fn(async (req: Request) =>
      req.headers.get('Authorization') === `Bearer ${TOKEN}` ? USER : null,
    ),
    loadSources: vi.fn(async (id: string) => sourcesOf(id)),
    findStored: vi.fn(async () => null),
    useQuota: vi.fn(async () => ({
      ok: true as const,
      quota: { remaining_this_hour: 9 },
      spendId: null,
    })),
    uploadPhoto: vi.fn(async (path: string, bytes: Uint8Array, mediaType: string) => {
      uploaded.push({ path, bytes: bytes.length, mediaType });
    }),
    removePhoto: vi.fn(async (path: string) => {
      removed.push(path);
    }),
    storeSubmission: vi.fn(async (args: StoreArgs): Promise<RpcResult> => {
      stored.push(args);
      return { ok: true, result: { ...STORED, direction: args.direction, unused_photos: [] } };
    }),
    startPreCheck: vi.fn((submissionId: string) => {
      preChecked.push(submissionId);
    }),
    ...overrides,
  };
  return { deps, stored, uploaded, removed, preChecked };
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

const BASE = {
  request_id: REQUEST,
  barcode: '0 12345 67890 5',
  label_fingerprint: 'v2:0123456789abcdef',
  scope: 'product',
};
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
        shown_fingerprint: 'v2:0123456789abcdef',
      },
    ]);
    expect(uploaded).toEqual([]);
    // One use, for this request.
    expect(deps.useQuota).toHaveBeenCalledOnce();
    expect(vi.mocked(deps.useQuota).mock.calls[0]![1]).toBe(REQUEST);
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
    const { deps } = fakeDeps({
      loadSources: async (id) => sourcesOf(id, [{ comesFrom: ['slaughter'] }]),
    });
    const res = await answer(await handleSubmitCorrection(request(STRICTER), deps));
    expect(res.status).toBe(422);
  });

  it('stores a safer claim with a photo, under the shopper and the request', async () => {
    const { deps, stored, uploaded, removed } = fakeDeps();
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
      {
        path: expect.stringMatching(photoPath('jpg')),
        bytes: JPEG.length,
        mediaType: 'image/jpeg',
      },
    ]);
    expect(removed).toEqual([]);
    expect(stored[0]).toMatchObject({
      comes_from: ['fermentation_additive'],
      direction: 'mixed',
      requested_scope: 'brand',
      file_path: uploaded[0]!.path,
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

  it('starts the pre-check of a stored suggestion, and of a repeat, but nothing else', async () => {
    const sent = fakeDeps();
    await handleSubmitCorrection(request(STRICTER), sent.deps);
    expect(sent.preChecked).toEqual(['sub-1']);

    const repeat = fakeDeps({
      findStored: async () => ({ ...FIRST, unused_photos: [] }),
    });
    await handleSubmitCorrection(request(SAFER), repeat.deps);
    expect(repeat.preChecked).toEqual(['sub-0']);
    expect(repeat.deps.useQuota).not.toHaveBeenCalled();

    const refusals: Partial<Deps>[] = [
      { useQuota: async () => ({ ok: false, response: new Response('{}', { status: 429 }) }) },
      { storeSubmission: async () => ({ ok: false, code: '22023', message: 'No.' }) },
      { storeSubmission: async () => ({ ok: false, code: null, message: 'HTTP 504' }) },
      { storeSubmission: async () => Promise.reject(new Error('down')) },
    ];
    for (const overrides of refusals) {
      const refused = fakeDeps(overrides);
      await handleSubmitCorrection(request(STRICTER), refused.deps);
      expect(refused.preChecked).toEqual([]);
    }
    const needsEvidence = fakeDeps();
    await handleSubmitCorrection(request(SAFER), needsEvidence.deps);
    expect(needsEvidence.preChecked).toEqual([]);
  });

  it('answers the same when the pre-check can’t start', async () => {
    const { deps } = fakeDeps({
      startPreCheck: () => {
        throw new Error('no EdgeRuntime');
      },
    });
    const res = await answer(await handleSubmitCorrection(request(STRICTER), deps));
    expect(res).toEqual({ status: 200, body: { ...STORED, direction: 'stricter' } });
  });

  it('answers a repeat with the first suggestion, without using the quota again', async () => {
    const { deps, stored } = fakeDeps({
      findStored: async () => ({ ...FIRST, unused_photos: [] }),
    });
    const res = await answer(await handleSubmitCorrection(request(STRICTER), deps));
    expect(res).toEqual({ status: 200, body: FIRST });
    expect(stored).toEqual([]);
    expect(deps.useQuota).not.toHaveBeenCalled();
  });

  it('answers a repeat with the first even if the rules have changed since', async () => {
    // Stored without evidence; a rule added since would make the same claim need some.
    const { deps } = fakeDeps({
      findStored: async () => ({ ...FIRST, unused_photos: [] }),
      loadSources: vi.fn(async (id: string) => sourcesOf(id, [{ comesFrom: ['slaughter'] }])),
    });
    const res = await answer(await handleSubmitCorrection(request(STRICTER), deps));
    expect(res).toEqual({ status: 200, body: FIRST });
    expect(deps.loadSources).not.toHaveBeenCalled();
  });

  it('removes the photos the database says nothing points to, and keeps them to itself', async () => {
    const unused = [`${USER}/${REQUEST}/a.jpg`, `${USER}/${REQUEST}/b.png`];
    // Found before anything else, or by store_submission when another try got there first.
    const found = fakeDeps({ findStored: async () => ({ ...FIRST, unused_photos: unused }) });
    const raced = fakeDeps({
      storeSubmission: async () => ({ ok: true, result: { ...FIRST, unused_photos: unused } }),
    });
    const photo = new Blob([PNG], { type: 'image/png' });
    for (const { deps, removed } of [found, raced]) {
      const res = await answer(await handleSubmitCorrection(request({ ...SAFER, photo }), deps));
      expect(res).toEqual({ status: 200, body: FIRST });
      expect(removed).toEqual(unused);
    }
    expect(found.uploaded).toEqual([]);
  });

  it('answers the same when an unused photo can’t be removed, and removes the others', async () => {
    const tried: string[] = [];
    const { deps } = fakeDeps({
      findStored: async () => ({ ...FIRST, unused_photos: ['a.jpg', 'b.jpg'] }),
      removePhoto: async (path) => {
        tried.push(path);
        if (path === 'a.jpg') throw new Error('HTTP 500');
      },
    });
    const res = await answer(await handleSubmitCorrection(request(STRICTER), deps));
    expect(res).toEqual({ status: 200, body: FIRST });
    expect(tried).toEqual(['a.jpg', 'b.jpg']);
  });

  it('fails without a photo left when the upload fails', async () => {
    const { deps, stored, removed } = fakeDeps({
      uploadPhoto: async () => Promise.reject(new Error('HTTP 500')),
    });
    const photo = new Blob([JPEG], { type: 'image/jpeg' });
    const res = await handleSubmitCorrection(request({ ...SAFER, photo }), deps);
    expect(res.status).toBe(500);
    expect(stored).toEqual([]);
    expect(removed).toEqual([expect.stringMatching(photoPath('jpg'))]);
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
    const { deps, uploaded, removed } = fakeDeps({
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
    expect(uploaded[0]!.path).toMatch(photoPath('png'));
    expect(removed).toEqual([uploaded[0]!.path]);
  });

  it('asks again when it can’t tell, and keeps the photo if it still can’t', async () => {
    const unknown: (() => Promise<RpcResult>)[] = [
      async () => Promise.reject(new Error('connection reset')),
      async () => ({ ok: false, code: null, message: 'HTTP 504' }),
      async () => ({ ok: false, code: 'PGRST003', message: 'pool' }),
      async () => ({ ok: false, code: '08006', message: 'lost' }),
    ];
    const photo = new Blob([JPEG], { type: 'image/jpeg' });
    for (const storeSubmission of unknown) {
      const store = vi.fn(storeSubmission);
      const { deps, removed } = fakeDeps({ storeSubmission: store });
      const res = await handleSubmitCorrection(request({ ...SAFER, photo }), deps);
      expect(res.status).toBe(500);
      expect(store).toHaveBeenCalledTimes(2);
      // The same suggestion, with the same photo.
      expect((store.mock.calls as unknown[][])[1]).toEqual((store.mock.calls as unknown[][])[0]);
      expect(removed).toEqual([]);

      // The second call's answer settles it.
      const result = { ...FIRST, unused_photos: [] };
      const then = fakeDeps({
        storeSubmission: vi
          .fn<Deps['storeSubmission']>()
          .mockImplementationOnce(storeSubmission)
          .mockResolvedValueOnce({ ok: true, result }),
      });
      const settled = await answer(
        await handleSubmitCorrection(request({ ...SAFER, photo }), then.deps),
      );
      expect(settled).toEqual({ status: 200, body: FIRST });
      expect(then.removed).toEqual([]);
    }
  });

  it('doesn’t take a later error for what happened to a call it never heard back from', async () => {
    // The second call waited for the first and gave up, or the first was late and it was refused
    // before it: the first may be stored yet.
    const photo = new Blob([JPEG], { type: 'image/jpeg' });
    const { deps, removed } = fakeDeps({
      storeSubmission: vi
        .fn<Deps['storeSubmission']>()
        .mockResolvedValueOnce({ ok: false, code: null, message: 'HTTP 504' })
        .mockResolvedValueOnce({ ok: false, code: '57014', message: 'statement timeout' }),
    });
    expect((await handleSubmitCorrection(request({ ...SAFER, photo }), deps)).status).toBe(500);
    expect(removed).toEqual([]);

    const refused = fakeDeps({
      storeSubmission: vi
        .fn<Deps['storeSubmission']>()
        .mockRejectedValueOnce(new Error('connection reset'))
        .mockResolvedValueOnce({ ok: false, code: '22023', message: 'The list has changed.' }),
    });
    const res = await handleSubmitCorrection(request({ ...SAFER, photo }), refused.deps);
    expect(res.status).toBe(400);
    expect(refused.removed).toEqual([]);
  });

  it('removes the photo, and doesn’t ask again, when the database undid the call', async () => {
    const photo = new Blob([JPEG], { type: 'image/jpeg' });
    const store = vi.fn<Deps['storeSubmission']>(async () => ({
      ok: false,
      code: '40P01',
      message: 'deadlock detected',
    }));
    const { deps, uploaded, removed } = fakeDeps({ storeSubmission: store });
    const res = await handleSubmitCorrection(request({ ...SAFER, photo }), deps);
    expect(res.status).toBe(500);
    expect(store).toHaveBeenCalledOnce();
    expect(removed).toEqual([uploaded[0]!.path]);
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
    ['no list fingerprint', { ...STRICTER, label_fingerprint: ' ' }, 'bad_request'],
    ['a bad list fingerprint', { ...STRICTER, label_fingerprint: 'DROP TABLE' }, 'bad_request'],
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

  it('refuses a photo that didn’t arrive whole', async () => {
    const { deps, uploaded } = fakeDeps();
    const cut = new Blob([JPEG.slice(0, 200)], { type: 'image/jpeg' });
    const res = await answer(await handleSubmitCorrection(request({ ...SAFER, photo: cut }), deps));
    expect(res).toEqual({
      status: 415,
      body: {
        error: 'unsupported_photo',
        message: 'That photo didn’t arrive whole. Add it again.',
      },
    });
    expect(uploaded).toEqual([]);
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

describe('endsWhole', () => {
  it('takes whole JPEG, PNG and WebP files, and refuses cut-off ones', () => {
    expect(endsWhole(JPEG, 'image/jpeg')).toBe(true);
    expect(endsWhole(new Uint8Array([...JPEG, 0, 0]), 'image/jpeg')).toBe(true);
    expect(endsWhole(JPEG.slice(0, -1), 'image/jpeg')).toBe(false);
    expect(endsWhole(PNG, 'image/png')).toBe(true);
    expect(endsWhole(PNG.slice(0, -4), 'image/png')).toBe(false);
    // RIFF, a size of 8 bytes after the first 8, WEBP, and 4 more bytes.
    const webp = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 8, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 1, 2, 3, 4,
    ]);
    expect(endsWhole(webp, 'image/webp')).toBe(true);
    expect(endsWhole(webp.slice(0, -1), 'image/webp')).toBe(false);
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
