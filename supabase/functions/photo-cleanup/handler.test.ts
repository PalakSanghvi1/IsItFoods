import { describe, expect, it, vi } from 'vitest';
import {
  BATCH,
  handleCleanup,
  MAX_BATCHES,
  sameSecret,
  type Deps,
  type PhotoToDelete,
} from './handler.ts';

const SECRET = 'a-long-random-secret';

/** A bucket and the database's pointers to it, as the clean-up sees them. */
function fakeDeps(waiting: PhotoToDelete[], overrides: Partial<Deps> = {}) {
  const bucket = new Set(waiting.map((p) => p.path));
  let due = [...waiting];
  const deps: Deps = {
    secret: SECRET,
    photosToDelete: vi.fn(async (max: number) => due.slice(0, max)),
    deletePhotos: vi.fn(async (paths: string[]) => {
      const gone = paths.filter((p) => bucket.has(p));
      for (const p of gone) bucket.delete(p);
      return gone;
    }),
    forgetDeleted: vi.fn(async (paths: string[]) => {
      const forgotten = paths.filter((p) => !bucket.has(p));
      due = due.filter((p) => !forgotten.includes(p.path));
      return forgotten.length;
    }),
    ...overrides,
  };
  return { deps, bucket };
}

function request(secret: string | null = SECRET, method = 'POST') {
  return new Request('http://localhost/functions/v1/photo-cleanup', {
    method,
    headers: secret === null ? {} : { 'x-cleanup-secret': secret },
  });
}

describe('the photo clean-up', () => {
  it('deletes the photos past their time and forgets them, and says how many of each', async () => {
    const { deps, bucket } = fakeDeps([
      { path: '00012345678905/a.jpg', reason: 'unconfirmed' },
      { path: '00012345678905/b.jpg', reason: 'unconfirmed' },
      { path: '00012345678905/c.jpg', reason: 'published' },
      { path: '00012345678905/d.jpg', reason: 'orphan' },
    ]);
    const res = await handleCleanup(request(), deps);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      deleted: { unconfirmed: 2, published: 1, orphan: 1 },
      forgotten: 4,
      rounds: 1,
    });
    expect(bucket.size).toBe(0);
    expect(deps.photosToDelete).toHaveBeenCalledWith(BATCH);
  });

  it('with nothing to delete, does nothing', async () => {
    const { deps } = fakeDeps([]);
    const res = await handleCleanup(request(), deps);
    expect(await res.json()).toEqual({ deleted: {}, forgotten: 0, rounds: 0 });
    expect(deps.deletePhotos).not.toHaveBeenCalled();
  });

  it('goes round until everything is done', async () => {
    const many = Array.from({ length: BATCH + 3 }, (_, i) => ({
      path: `00012345678905/${i}.jpg`,
      reason: 'waiting' as const,
    }));
    const { deps, bucket } = fakeDeps(many);
    const out = (await (await handleCleanup(request(), deps)).json()) as Record<string, unknown>;
    expect(out).toMatchObject({ deleted: { waiting: BATCH + 3 }, rounds: 2 });
    expect(bucket.size).toBe(0);
  });

  it('stops after its rounds, leaving the rest for the next day', async () => {
    const many = Array.from({ length: BATCH * (MAX_BATCHES + 1) }, (_, i) => ({
      path: `p/${i}.jpg`,
      reason: 'orphan' as const,
    }));
    const { deps, bucket } = fakeDeps(many);
    const out = (await (await handleCleanup(request(), deps)).json()) as Record<string, unknown>;
    expect(out).toMatchObject({ rounds: MAX_BATCHES });
    expect(bucket.size).toBe(BATCH);
  });

  it('forgets a photo that was gone already', async () => {
    const { deps, bucket } = fakeDeps([{ path: 'p/gone.jpg', reason: 'published' }]);
    bucket.clear();
    const out = (await (await handleCleanup(request(), deps)).json()) as Record<string, unknown>;
    expect(out).toEqual({ deleted: {}, forgotten: 1, rounds: 1 });
  });

  it('stops when a round changes nothing, rather than going round for ever', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { deps } = fakeDeps([{ path: 'p/stuck.jpg', reason: 'waiting' }], {
      deletePhotos: vi.fn(async () => []),
      forgetDeleted: vi.fn(async () => 0),
    });
    const res = await handleCleanup(request(), deps);
    log.mockRestore();
    expect(res.status).toBe(500);
    expect(deps.photosToDelete).toHaveBeenCalledTimes(1);
  });

  it('says what it did when storage or the database fails partway', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { deps, bucket } = fakeDeps([{ path: 'p/a.jpg', reason: 'unconfirmed' }], {
      forgetDeleted: vi.fn(async () => Promise.reject(new Error('database is down'))),
    });
    const res = await handleCleanup(request(), deps);
    log.mockRestore();
    expect(res.status).toBe(502);
    // The photo is gone, and the database still points to it: the next run forgets it.
    expect(bucket.size).toBe(0);
  });

  it.each([
    ['without the secret', request(null)],
    ['with the wrong secret', request('guess')],
    ['with a secret that only starts the same', request(`${SECRET}x`)],
  ])('does nothing %s', async (_, req) => {
    const { deps } = fakeDeps([{ path: 'p/a.jpg', reason: 'unconfirmed' }]);
    const res = await handleCleanup(req, deps);
    expect(res.status).toBe(401);
    expect(deps.photosToDelete).not.toHaveBeenCalled();
  });

  it('does nothing until it has a secret of its own', async () => {
    const { deps } = fakeDeps([], { secret: null });
    expect((await handleCleanup(request(''), deps)).status).toBe(503);
  });

  it('only takes POST', async () => {
    const { deps } = fakeDeps([]);
    expect((await handleCleanup(request(SECRET, 'GET'), deps)).status).toBe(405);
  });
});

describe('sameSecret', () => {
  it('is true only for the same text', async () => {
    expect(await sameSecret(SECRET, SECRET)).toBe(true);
    expect(await sameSecret('', SECRET)).toBe(false);
    expect(await sameSecret(SECRET.toUpperCase(), SECRET)).toBe(false);
  });
});
