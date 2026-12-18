import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RpcResult } from '../_shared/supabase-rest.ts';
import { handleDeleteMyData, MAX_ROUNDS, type Deps } from './handler.ts';

const SHOPPER = '0b5b1a9e-4c1f-4a57-9d3e-3f1f6f0a7c11';
const OTHER = '7d1e2c3b-0000-4000-8000-000000000002';

/** Each shopper's photos by bucket, and delete_shopper as the database does it. */
function project(photos: Record<string, Record<string, string[]>>, perRound = 500) {
  const users = new Set(Object.keys(photos));
  const deps: Deps = {
    checkSession: vi.fn(async () => (users.has(SHOPPER) ? { id: SHOPPER } : ('deleted' as const))),
    deleteShopper: vi.fn(async (shopper: string): Promise<RpcResult> => {
      const left = Object.entries(photos[shopper] ?? {}).map(([bucket, paths]) => [
        bucket,
        paths.slice(0, perRound),
      ]);
      if (left.some(([, paths]) => paths!.length > 0)) {
        return { ok: true, result: { deleted: false, photos: Object.fromEntries(left) } };
      }
      users.delete(shopper);
      return { ok: true, result: { deleted: true } };
    }),
    deletePhotos: vi.fn(async (bucket: string, paths: string[]) => {
      for (const theirs of Object.values(photos)) {
        theirs[bucket] = (theirs[bucket] ?? []).filter((p) => !paths.includes(p));
      }
    }),
  };
  return { deps, photos, users };
}

const request = (init: RequestInit = {}) =>
  new Request('http://localhost/functions/v1/delete-my-data', { method: 'POST', ...init });

async function run(deps: Deps, req = request()) {
  const res = await handleDeleteMyData(req, deps);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe('delete my data', () => {
  let logged: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('deletes the photos, then the shopper, and leaves another shopper’s alone', async () => {
    const { deps, photos, users } = project({
      [SHOPPER]: {
        'label-photos': ['1/a.jpg', '1/b.jpg'],
        'evidence-photos': [`${SHOPPER}/x.jpg`],
      },
      [OTHER]: { 'label-photos': ['1/c.jpg'], 'evidence-photos': [`${OTHER}/y.jpg`] },
    });
    expect(await run(deps)).toEqual({ status: 200, body: { deleted: true } });
    expect(photos[SHOPPER]).toEqual({ 'label-photos': [], 'evidence-photos': [] });
    expect(photos[OTHER]).toEqual({
      'label-photos': ['1/c.jpg'],
      'evidence-photos': [`${OTHER}/y.jpg`],
    });
    expect([...users]).toEqual([OTHER]);
  });

  it('goes by the session alone, whatever the request says', async () => {
    const { deps, users } = project({ [SHOPPER]: {}, [OTHER]: {} });
    const req = new Request(`http://localhost/functions/v1/delete-my-data?shopper=${OTHER}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ shopper: OTHER, id: OTHER }),
    });
    expect((await run(deps, req)).status).toBe(200);
    expect(deps.deleteShopper).toHaveBeenCalledWith(SHOPPER);
    expect([...users]).toEqual([OTHER]);
  });

  it('asks Storage for nothing when there are no photos', async () => {
    const { deps } = project({ [SHOPPER]: { 'label-photos': [], 'evidence-photos': ['x'] } });
    await run(deps);
    expect(deps.deletePhotos).toHaveBeenCalledTimes(1);
    expect(deps.deletePhotos).toHaveBeenCalledWith('evidence-photos', ['x']);
  });

  it('goes round until every photo is gone', async () => {
    const many = Array.from({ length: 7 }, (_, i) => `1/${i}.jpg`);
    const { deps } = project({ [SHOPPER]: { 'label-photos': many } }, 3);
    expect((await run(deps)).body).toEqual({ deleted: true });
    expect(deps.deletePhotos).toHaveBeenCalledTimes(3);
  });

  it('never says it’s done while a photo is left', async () => {
    const { deps, users } = project({ [SHOPPER]: { 'label-photos': ['1/stuck.jpg'] } });
    deps.deletePhotos = vi.fn(async () => {});
    const { status, body } = await run(deps);
    expect(status).toBe(502);
    expect(body.deleted).toBeUndefined();
    expect(body.error).toBe('not_finished');
    expect(deps.deleteShopper).toHaveBeenCalledTimes(MAX_ROUNDS);
    expect(users.has(SHOPPER)).toBe(true);
  });

  it('a run that stops partway is finished by the next', async () => {
    const { deps, photos, users } = project({
      [SHOPPER]: { 'label-photos': ['1/a.jpg'], 'evidence-photos': ['x.jpg'] },
    });
    const works = deps.deletePhotos;
    deps.deletePhotos = vi.fn(async (bucket, paths) => {
      if (bucket === 'evidence-photos') throw new Error('deleting photos: HTTP 500');
      await works(bucket, paths);
    });
    expect((await run(deps)).status).toBe(502);
    expect(photos[SHOPPER]).toEqual({ 'label-photos': [], 'evidence-photos': ['x.jpg'] });
    expect(users.has(SHOPPER)).toBe(true);

    deps.deletePhotos = works;
    expect(await run(deps)).toEqual({ status: 200, body: { deleted: true } });
    expect(users.has(SHOPPER)).toBe(false);
  });

  it('says it’s done to someone who asks again because the answer got lost', async () => {
    const { deps } = project({ [SHOPPER]: {} });
    await run(deps);
    expect(await run(deps)).toEqual({ status: 200, body: { deleted: true } });
    expect(deps.deleteShopper).toHaveBeenCalledTimes(1);
  });

  it('refuses without a session, before touching anything', async () => {
    const { deps } = project({ [SHOPPER]: { 'label-photos': ['1/a.jpg'] } });
    deps.checkSession = vi.fn(async () => null);
    expect((await run(deps)).status).toBe(401);
    expect(deps.deleteShopper).not.toHaveBeenCalled();
    expect(deps.deletePhotos).not.toHaveBeenCalled();
  });

  it('refuses the owner’s account, and deletes no photo', async () => {
    const { deps } = project({ [SHOPPER]: { 'label-photos': ['1/a.jpg'] } });
    deps.deleteShopper = vi.fn(async () => ({
      ok: false as const,
      code: '42501',
      message: 'The owner’s account can’t be deleted from the app.',
    }));
    const { status, body } = await run(deps);
    expect(status).toBe(403);
    expect(body.message).toBe('The owner’s account can’t be deleted from the app.');
    expect(deps.deletePhotos).not.toHaveBeenCalled();
  });

  it.each([
    ['checking the session', { checkSession: () => Promise.reject(new Error('down')) }],
    ['reaching the database', { deleteShopper: () => Promise.reject(new Error('down')) }],
    [
      'the database',
      { deleteShopper: async () => ({ ok: false as const, code: '40P01', message: 'deadlock' }) },
    ],
  ])('says it isn’t done when %s fails, without saying why to the app', async (_, broken) => {
    const { deps } = project({ [SHOPPER]: {} });
    const { status, body } = await run({ ...deps, ...broken });
    expect(status).toBe(502);
    expect(body).toEqual({
      error: 'not_finished',
      message: 'Your data isn’t all deleted yet. Try again in a moment.',
    });
    expect(logged).toHaveBeenCalledOnce();
  });

  it('only takes POST', async () => {
    const { deps } = project({ [SHOPPER]: {} });
    expect((await run(deps, request({ method: 'GET' }))).status).toBe(405);
    expect(deps.checkSession).not.toHaveBeenCalled();
  });
});
