/**
 * Two tries of the same suggestion (the same request id) at the same moment, in every order their
 * calls to Supabase can arrive. The in-memory Supabase here keeps the promises of the migration
 * 20261124192000_submission_tries.sql; its own tests (supabase/tests/database/corrections.test.sql
 * and ai_limits.test.sql) and scripts/check-corrections.ts check that the real one does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RpcResult } from '../_shared/supabase-rest.ts';
import { handleSubmitCorrection, type Deps, type StoreArgs } from './handler.ts';
import { TINY_JPEG as JPEG } from './test-images.ts';

const USER = '00000000-0000-0000-0000-00000000000a';
const REQUEST = '11111111-2222-4333-8444-555555555555';

/** One shopper's Supabase: the quota, the bucket and the suggestions. */
function fakeSupabase() {
  const bucket = new Map<string, Uint8Array>();
  const rows: StoreArgs[] = [];
  /** The uses so far, and how many more tries each request's covers. */
  const quota = { uses: 0, limit: 10, requests: new Map<string, number>() };
  const stored = (repeat: boolean) => ({
    submission_id: 'sub-1',
    status: 'pending',
    direction: null,
    repeat,
    unused_photos: [...bucket.keys()].filter((path) => path !== rows[0]!.file_path),
  });
  const deps: Deps = {
    verifyShopper: async () => USER,
    loadSources: async () => null,
    findStored: async () => (rows[0] ? stored(true) : null),
    useQuota: async (_, requestId) => {
      let covered = quota.requests.get(requestId) ?? 0;
      if (covered === 0) {
        if (quota.uses >= quota.limit) {
          return { ok: false, response: new Response('{"message":"limit"}', { status: 429 }) };
        }
        quota.uses++;
        covered = 10;
      }
      quota.requests.set(requestId, covered - 1);
      return { ok: true, quota: {}, useId: `use-${requestId}` };
    },
    uploadPhoto: async (path, bytes) => {
      if (bucket.has(path)) throw new Error('HTTP 409');
      bucket.set(path, bytes);
    },
    removePhoto: async (path) => {
      bucket.delete(path);
    },
    storeSubmission: async (args) => {
      if (rows[0]) return { ok: true, result: stored(true) };
      if (args.file_path !== null && !bucket.has(args.file_path)) {
        return { ok: false, code: '22023', message: "Your photo didn't arrive. Send it again." };
      }
      rows.push(args);
      return { ok: true, result: stored(false) };
    },
    startPreCheck: () => {},
  };
  return { deps, bucket, rows, quota };
}
type Supabase = ReturnType<typeof fakeSupabase>;

function send(deps: Deps): Promise<Response> {
  const form = new FormData();
  form.set('request_id', REQUEST);
  form.set('barcode', '0 12345 67890 5');
  form.set('label_fingerprint', 'v2:0123456789abcdef');
  form.set('scope', 'product');
  form.set('note', 'The maker replied.');
  form.set('photo', new Blob([JPEG], { type: 'image/jpeg' }));
  const req = new Request('http://localhost/x', { method: 'POST', body: form });
  return handleSubmitCorrection(req, deps);
}

/** A try that makes one call at a time: each call waits for step() before it reaches Supabase. */
function startTry(deps: Deps) {
  let release: (() => void) | null = null;
  let paused!: () => void;
  let atPause = new Promise<void>((r) => (paused = r));
  let answer: Response | null = null;
  const gated =
    <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      await new Promise<void>((r) => {
        release = r;
        paused();
      });
      return call(...args);
    };
  const done = send({
    ...deps,
    findStored: gated(deps.findStored),
    useQuota: gated(deps.useQuota),
    uploadPhoto: gated(deps.uploadPhoto),
    storeSubmission: gated(deps.storeSubmission),
    removePhoto: gated(deps.removePhoto),
  }).then((res) => {
    answer = res;
    paused();
  });
  return {
    answer: () => answer,
    /** Lets its next call through, and waits until it's about to make another or is done. */
    async step() {
      await atPause;
      if (answer) return;
      atPause = new Promise((r) => (paused = r));
      release!();
      await atPause;
    },
    /** Runs it to its answer. */
    async finish() {
      while (!answer) await this.step();
      await done;
    },
  };
}

/** Every order of the two tries' first `calls` calls each: 0 is the first try's turn. */
function orders(calls: number): number[][] {
  const all: number[][] = [];
  const grow = (order: number[], left: [number, number]) => {
    if (left[0] === 0 && left[1] === 0) all.push(order);
    if (left[0] > 0) grow([...order, 0], [left[0] - 1, left[1]]);
    if (left[1] > 0) grow([...order, 1], [left[0], left[1] - 1]);
  };
  grow([], [calls, calls]);
  return all;
}

async function bodyOf(res: Response) {
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** The suggestion is there once, with its photo and no other, and the quota was used once. */
function expectSettled(s: Supabase) {
  expect(s.rows).toHaveLength(1);
  expect([...s.bucket.keys()]).toEqual([s.rows[0]!.file_path]);
  expect(s.bucket.get(s.rows[0]!.file_path!)).toEqual(JPEG);
  expect(s.quota.uses).toBe(1);
}

/** Whatever has happened so far, a stored suggestion has its photo. Not expect(), for speed. */
function expectEvidence(s: Supabase) {
  if (s.rows.length > 1) throw new Error('stored twice');
  for (const row of s.rows) {
    if (!s.bucket.has(row.file_path!)) throw new Error('stored without its photo');
  }
}

// Failed calls are logged; the tests make many.
beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}));
afterEach(() => void vi.restoreAllMocks());

describe('two tries of the same suggestion at the same moment', () => {
  // Each looks for an earlier copy, uses the quota, uploads, stores, and may remove a photo.
  const ALL = orders(5);

  it('are stored once, with the photo, on one use of the quota, with the same answer', async () => {
    const winners = new Set<number>();
    for (const order of ALL) {
      const s = fakeSupabase();
      const tries = [startTry(s.deps), startTry(s.deps)];
      for (const turn of order) {
        await tries[turn]!.step();
        expectEvidence(s);
      }
      for (const t of tries) await t.finish();

      const answers = await Promise.all(tries.map((t) => bodyOf(t.answer()!)));
      for (const { status, body } of answers) {
        expect(status).toBe(200);
        expect({ ...body, repeat: null }).toEqual({
          submission_id: 'sub-1',
          status: 'pending',
          direction: null,
          repeat: null,
        });
      }
      // One of them stored it, and the other repeats it.
      expect(answers.map((a) => a.body.repeat).sort()).toEqual([false, true]);
      winners.add(answers.findIndex((a) => a.body.repeat === false));
      expectSettled(s);
    }
    expect([...winners].sort()).toEqual([0, 1]);
  });

  it('both go through on the shopper’s last use', async () => {
    for (const order of ALL) {
      const s = fakeSupabase();
      s.quota.limit = 1;
      const tries = [startTry(s.deps), startTry(s.deps)];
      for (const turn of order) await tries[turn]!.step();
      for (const t of tries) await t.finish();
      expect(tries.map((t) => t.answer()!.status)).toEqual([200, 200]);
      expectSettled(s);
    }
  });

  it('both hear the limit, and leave nothing, when no use is left', async () => {
    for (const order of ALL) {
      const s = fakeSupabase();
      s.quota.limit = 0;
      const tries = [startTry(s.deps), startTry(s.deps)];
      for (const turn of order) await tries[turn]!.step();
      for (const t of tries) await t.finish();
      expect(tries.map((t) => t.answer()!.status)).toEqual([429, 429]);
      expect(await tries[0]!.answer()!.text()).toBe('{"message":"limit"}');
      expect(s.rows).toEqual([]);
      expect(s.bucket.size).toBe(0);
    }
  });
});

describe('when one of two tries fails', () => {
  // Both have looked for an earlier copy and found none. Then each uses the quota, uploads and
  // stores, and may store again or remove a photo, or both.
  const FOUR = orders(4).map((order) => [0, 1, ...order]);
  const FIVE = orders(5).map((order) => [0, 1, ...order]);
  /** Runs the first try with `failing` in place of some calls, against one that works. */
  async function each(
    failing: (s: Supabase) => Partial<Deps>,
    check: (s: Supabase, first: number, second: number) => void,
    all = FOUR,
  ) {
    for (const order of all) {
      const s = fakeSupabase();
      const tries = [startTry({ ...s.deps, ...failing(s) }), startTry(s.deps)];
      for (const turn of order) {
        await tries[turn]!.step();
        expectEvidence(s);
      }
      for (const t of tries) await t.finish();
      check(s, tries[0]!.answer()!.status, tries[1]!.answer()!.status);
    }
  }
  const settledFor = (statuses: number[]) => (s: Supabase, first: number, second: number) => {
    expect(statuses).toContain(first);
    expect(second).toBe(200);
    expectSettled(s);
  };

  it('keeps the other’s photo when the first’s upload fails', async () => {
    await each(
      () => ({ uploadPhoto: async () => Promise.reject(new Error('HTTP 500')) }),
      settledFor([200, 500]),
    );
  });

  it('removes a photo whose upload failed after it had arrived', async () => {
    await each(
      (s) => ({
        uploadPhoto: async (path, bytes, type) => {
          await s.deps.uploadPhoto(path, bytes, type);
          throw new Error('connection reset');
        },
      }),
      settledFor([200, 500]),
    );
  });

  it('keeps the other’s photo when the first’s call is undone', async () => {
    await each(
      () => ({ storeSubmission: async () => ({ ok: false, code: '40P01', message: 'deadlock' }) }),
      settledFor([200, 500]),
    );
  });

  // What can have happened to a call whose answer never came back.
  const lost: [string, (s: Supabase, args: StoreArgs) => Promise<RpcResult>][] = [
    ['never reached the database', async () => Promise.reject(new Error('refused'))],
    [
      'was stored, and the connection broke',
      async (s, args) => {
        await s.deps.storeSubmission(args);
        throw new Error('connection reset');
      },
    ],
    [
      'was stored, and a gateway answered instead',
      async (s, args) => {
        await s.deps.storeSubmission(args);
        return { ok: false, code: null, message: 'HTTP 504' };
      },
    ],
  ];
  it.each(lost)('settles it with a second call when the first’s %s', async (_, firstCall) => {
    await each(
      (s) => {
        let calls = 0;
        return {
          storeSubmission: (args) =>
            ++calls === 1 ? firstCall(s, args) : s.deps.storeSubmission(args),
        };
      },
      settledFor([200]),
      FIVE,
    );
  });

  it.each(lost)('never loses a stored photo when both its calls’ %s', async (_, everyCall) => {
    for (const order of FIVE) {
      const s = fakeSupabase();
      const tries = [
        startTry({ ...s.deps, storeSubmission: (args) => everyCall(s, args) }),
        startTry(s.deps),
      ];
      for (const turn of order) {
        await tries[turn]!.step();
        expectEvidence(s);
      }
      for (const t of tries) await t.finish();
      // It can't tell, so it keeps its photo. The app's next try clears up.
      expect([200, 500]).toContain(tries[0]!.answer()!.status);
      expect(tries[1]!.answer()!.status).toBe(200);
      expect((await send(s.deps)).status).toBe(200);
      expectSettled(s);
    }
  });

  it('never loses a stored photo when its second call gives up waiting for the first', async () => {
    const s = fakeSupabase();
    // The first call has the request's lock and has seen the photo, but it's slow: a gateway stops
    // waiting for it, and it's only stored after the second call has timed out on the lock.
    let commit!: () => void;
    let calls = 0;
    const res = await send({
      ...s.deps,
      storeSubmission: async (args) => {
        if (++calls > 1) return { ok: false, code: '57014', message: 'statement timeout' };
        commit = () => void s.rows.push(args);
        return { ok: false, code: null, message: 'HTTP 504' };
      },
    });
    expect(res.status).toBe(500);
    commit();
    expectEvidence(s);
    // The next try, or another that was waiting for the lock too.
    expect((await bodyOf(await send(s.deps))).body).toMatchObject({ repeat: true });
    expectSettled(s);
  });

  it('never loses a stored photo, or leaves one, when the first dies at any call', async () => {
    for (let lives = 0; lives <= 6; lives++) {
      const s = fakeSupabase();
      const died = startTry(s.deps);
      for (let i = 0; i < lives; i++) await died.step();
      expectEvidence(s);
      // Then the app tries again.
      expect((await send(s.deps)).status).toBe(200);
      expectSettled(s);
    }
  });

  it('never loses a stored photo when its second call is refused before a late first', async () => {
    const s = fakeSupabase();
    let late!: () => Promise<RpcResult>;
    let calls = 0;
    const res = await send({
      ...s.deps,
      storeSubmission: async (args) => {
        if (++calls > 1) return { ok: false, code: '22023', message: 'The list has changed.' };
        late = () => s.deps.storeSubmission(args);
        throw new Error('connection reset');
      },
    });
    expect(await bodyOf(res)).toMatchObject({
      status: 400,
      body: { message: 'The list has changed.' },
    });
    // And then changed back.
    expect(await late()).toMatchObject({ ok: true });
    expectEvidence(s);
    expect((await bodyOf(await send(s.deps))).body).toMatchObject({ repeat: true });
    expectSettled(s);
  });

  it('leaves no photo when every try is refused', async () => {
    for (const order of FIVE) {
      const s = fakeSupabase();
      const refused: Deps = {
        ...s.deps,
        storeSubmission: async () => ({ ok: false, code: 'P0002', message: 'Not found.' }),
      };
      const tries = [startTry(refused), startTry(refused)];
      for (const turn of order) await tries[turn]!.step();
      for (const t of tries) await t.finish();
      expect(tries.map((t) => t.answer()!.status)).toEqual([404, 404]);
      expect(s.bucket.size).toBe(0);
      expect(s.quota.uses).toBe(1);
    }
  });
});
