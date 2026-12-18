import { describe, expect, it, vi } from 'vitest';

import { Api, ApiError, type Session, type SessionStore } from './supabase';

const URL_ = 'https://project.supabase.co';
const KEY = 'sb_publishable_test';
const NOW = 1_800_000_000_000;

interface Call {
  path: string;
  body: unknown;
  headers: Record<string, string>;
}

/** A stand-in for the project: answers each request from the handler, and records it. */
function fakeProject(handler: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const call = {
      path: String(input).replace(URL_, ''),
      body: init?.body instanceof FormData ? init.body : JSON.parse(String(init?.body)),
      headers: init?.headers as Record<string, string>,
    };
    calls.push(call);
    return handler(call);
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

function memoryStore(initial: Session | null = null) {
  const store = {
    saved: initial,
    load: async () => store.saved,
    save: async (s: Session) => {
      store.saved = s;
    },
    clear: async () => {
      store.saved = null;
    },
  };
  return store satisfies SessionStore;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

let issued = 0;
function newSession(): Response {
  issued++;
  return json({
    access_token: `access-${issued}`,
    refresh_token: `refresh-${issued}`,
    expires_at: NOW / 1000 + 3600,
  });
}

/** A project that signs up, refreshes, and answers `lookup_product` with the token it saw. */
function workingProject() {
  return fakeProject((call) => {
    if (call.path === '/auth/v1/signup') return newSession();
    if (call.path === '/auth/v1/token?grant_type=refresh_token') return newSession();
    if (call.path === '/rest/v1/rpc/lookup_product') {
      return json({
        token: call.headers.Authorization,
        barcode: (call.body as { barcode: string }).barcode,
      });
    }
    return json({ message: 'not found' }, 404);
  });
}

function api(project: { fetch: typeof fetch }, store: SessionStore = memoryStore()) {
  return new Api({ url: URL_, key: KEY, fetch: project.fetch, store, now: () => NOW });
}

describe('Api', () => {
  it('signs in anonymously on the first call, then calls the function as that shopper', async () => {
    const project = workingProject();
    const store = memoryStore();
    const result = await api(project, store).rpc('lookup_product', { barcode: '1' });

    expect(project.calls.map((c) => c.path)).toEqual([
      '/auth/v1/signup',
      '/rest/v1/rpc/lookup_product',
    ]);
    expect(project.calls[0]!.headers).toEqual({ apikey: KEY, 'Content-Type': 'application/json' });
    const token = store.saved!.accessToken;
    expect(result).toEqual({ token: `Bearer ${token}`, barcode: '1' });
    expect(project.calls[1]!.headers.apikey).toBe(KEY);
  });

  it('keeps using the saved session while it’s valid', async () => {
    const project = workingProject();
    const store = memoryStore({
      accessToken: 'saved',
      refreshToken: 'r',
      expiresAt: NOW / 1000 + 600,
    });
    const client = api(project, store);
    await client.rpc('lookup_product', { barcode: '1' });
    await client.rpc('lookup_product', { barcode: '2' });
    expect(project.calls.map((c) => c.path)).toEqual([
      '/rest/v1/rpc/lookup_product',
      '/rest/v1/rpc/lookup_product',
    ]);
    expect(project.calls.every((c) => c.headers.Authorization === 'Bearer saved')).toBe(true);
  });

  it('keeps the shopper’s session when the project only says to slow down', async () => {
    const project = fakeProject((call) =>
      call.path.startsWith('/auth/v1/token') ? json({ msg: 'Too many requests' }, 429) : json({}),
    );
    const old = { accessToken: 'old', refreshToken: 'good', expiresAt: 0 };
    const store = memoryStore(old);
    await expect(api(project, store).rpc('lookup_product', { barcode: '1' })).rejects.toMatchObject(
      { kind: 'server', status: 429 },
    );
    expect(project.calls.map((c) => c.path)).toEqual(['/auth/v1/token?grant_type=refresh_token']);
    expect(store.saved).toEqual(old);
  });

  it('gives the shopper’s id from the session on the phone, without connecting', async () => {
    const id = '0b5b1a9e-4c1f-4a57-9d3e-3f1f6f0a7c11';
    const claims = btoa(JSON.stringify({ sub: id, note: 'ÿ>?~'.repeat(3).slice(1) }));
    const session = (payload: string) => ({
      accessToken: `header.${payload.replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '')}.signature`,
      refreshToken: 'r',
      expiresAt: 0,
    });
    const project = workingProject();
    expect(await api(project, memoryStore(session(claims))).shopperId()).toBe(id);
    // Not signed in yet, or a token that can't be read.
    expect(await api(project, memoryStore()).shopperId()).toBeNull();
    expect(await api(project, memoryStore(session(btoa('{}')))).shopperId()).toBeNull();
    expect(await api(project, memoryStore(session('not base64'))).shopperId()).toBeNull();
    expect(project.calls).toEqual([]);
  });

  it('renews a session that’s about to expire', async () => {
    const project = workingProject();
    const store = memoryStore({
      accessToken: 'old',
      refreshToken: 'old-refresh',
      expiresAt: NOW / 1000 + 30,
    });
    await api(project, store).rpc('lookup_product', { barcode: '1' });
    expect(project.calls[0]).toMatchObject({
      path: '/auth/v1/token?grant_type=refresh_token',
      body: { refresh_token: 'old-refresh' },
    });
    expect(store.saved!.accessToken).not.toBe('old');
  });

  it('starts a new anonymous session when the project refuses the refresh token', async () => {
    const project = fakeProject((call) => {
      if (call.path.startsWith('/auth/v1/token')) return json({ error: 'invalid_grant' }, 400);
      if (call.path === '/auth/v1/signup') return newSession();
      return json({ ok: true });
    });
    const store = memoryStore({ accessToken: 'old', refreshToken: 'revoked', expiresAt: 0 });
    await api(project, store).rpc('lookup_product', { barcode: '1' });
    expect(project.calls.map((c) => c.path)).toEqual([
      '/auth/v1/token?grant_type=refresh_token',
      '/auth/v1/signup',
      '/rest/v1/rpc/lookup_product',
    ]);
  });

  it('renews once and tries again when the function says the token is no good', async () => {
    let rejected = false;
    const project = fakeProject((call) => {
      if (call.path.startsWith('/auth/v1/token')) return newSession();
      if (!rejected) {
        rejected = true;
        return json({ message: 'JWT expired' }, 401);
      }
      return json({ ok: true });
    });
    const store = memoryStore({
      accessToken: 'stale',
      refreshToken: 'r',
      expiresAt: NOW / 1000 + 600,
    });
    expect(await api(project, store).rpc('lookup_product', { barcode: '1' })).toEqual({ ok: true });
    expect(project.calls.map((c) => c.path)).toEqual([
      '/rest/v1/rpc/lookup_product',
      '/auth/v1/token?grant_type=refresh_token',
      '/rest/v1/rpc/lookup_product',
    ]);
  });

  it('can sign in ahead of the first call', async () => {
    const project = workingProject();
    const client = api(project);
    await client.signIn();
    await client.rpc('lookup_product', { barcode: '1' });
    expect(project.calls.map((c) => c.path)).toEqual([
      '/auth/v1/signup',
      '/rest/v1/rpc/lookup_product',
    ]);
  });

  it('signs in only once when calls start together', async () => {
    const project = workingProject();
    const client = api(project);
    await Promise.all([1, 2, 3].map((n) => client.rpc('lookup_product', { barcode: String(n) })));
    expect(project.calls.filter((c) => c.path === '/auth/v1/signup')).toHaveLength(1);
  });

  it('reports no signal as offline', async () => {
    const project = fakeProject(() => {
      throw new TypeError('Network request failed');
    });
    await expect(api(project).rpc('lookup_product', { barcode: '1' })).rejects.toMatchObject({
      kind: 'offline',
    });
  });

  it('reports Expo’s fetch failing to reach the server as offline', async () => {
    // What expo/fetch's FetchError says when the native request fails.
    for (const message of [
      'fetch failed: The Internet connection appears to be offline.',
      'fetch failed: A server with the specified hostname could not be found.',
    ]) {
      const project = fakeProject(() => {
        throw new Error(message);
      });
      await expect(api(project).rpc('lookup_product', { barcode: '1' })).rejects.toMatchObject({
        kind: 'offline',
      });
    }
  });

  it('reports a request that couldn’t be built as a failed request, not as no connection', async () => {
    // expo/fetch throws these while building the request, before anything is sent.
    for (const error of [
      new Error('Unsupported FormDataPart implementation'),
      new TypeError('Unsupported BodyInit type'),
    ]) {
      const project = fakeProject(() => {
        throw error;
      });
      await expect(api(project).rpc('lookup_product', { barcode: '1' })).rejects.toMatchObject({
        kind: 'request',
      });
    }
  });

  it('reports a connection lost partway through the answer as offline', async () => {
    const project = fakeProject((call) => {
      if (call.path === '/auth/v1/signup') return newSession();
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"barcode":'));
          controller.error(new Error('The network connection was lost.'));
        },
      });
      return new Response(body, { status: 200 });
    });
    await expect(api(project).rpc('lookup_product', { barcode: '1' })).rejects.toMatchObject({
      kind: 'offline',
    });
  });

  it('reports a slow server as a timeout', async () => {
    const fetch = ((_: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      })) as typeof globalThis.fetch;
    const client = new Api({ url: URL_, key: KEY, fetch, store: memoryStore(), timeoutMs: 10 });
    await expect(client.rpc('lookup_product', { barcode: '1' })).rejects.toMatchObject({
      kind: 'timeout',
    });
  });

  it('reports an answer that stalls partway through as a timeout', async () => {
    let signal: AbortSignal | undefined;
    const fetch = (async (_: unknown, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"access_token":'));
          signal?.addEventListener('abort', () => controller.error(new Error('aborted')));
        },
      });
      return new Response(body, { status: 200 });
    }) as typeof globalThis.fetch;
    const client = new Api({ url: URL_, key: KEY, fetch, store: memoryStore(), timeoutMs: 10 });
    await expect(client.signIn()).rejects.toMatchObject({ kind: 'timeout' });
  });

  it('reports a sign-in answer that isn’t a session as a server error', async () => {
    const project = fakeProject(() => new Response('<html>', { status: 200 }));
    await expect(api(project).signIn()).rejects.toMatchObject({ kind: 'server' });
  });

  it('reports a server error with its status', async () => {
    const project = fakeProject((call) =>
      call.path === '/auth/v1/signup' ? newSession() : json({ message: 'bad barcode' }, 400),
    );
    const error = await api(project)
      .rpc('lookup_product', { barcode: 'x' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ kind: 'server', status: 400, detail: 'bad barcode' });
  });

  it('keeps no detail when the error body has no message', async () => {
    const project = fakeProject((call) =>
      call.path === '/auth/v1/signup' ? newSession() : new Response('Bad gateway', { status: 502 }),
    );
    const error = await api(project)
      .rpc('lookup_product', { barcode: 'x' })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ kind: 'server', status: 502, detail: undefined });
    expect((error as ApiError).message).toContain('Bad gateway');
  });

  it('says so when the app was built without the project settings', async () => {
    const client = new Api({
      url: '',
      key: '',
      fetch: workingProject().fetch,
      store: memoryStore(),
    });
    await expect(client.rpc('lookup_product', { barcode: '1' })).rejects.toMatchObject({
      kind: 'config',
    });
  });
});

describe('Api.callFunction', () => {
  function form() {
    const f = new FormData();
    f.append('photo', new Blob(['jpeg'], { type: 'image/jpeg' }));
    return f;
  }

  it('signs in, then posts the form to the Edge Function as that shopper', async () => {
    const project = fakeProject((call) =>
      call.path === '/auth/v1/signup' ? newSession() : json({ outcome: 'read' }),
    );
    const store = memoryStore();
    const sent = form();
    const result = await api(project, store).callFunction('read-label', sent);

    expect(result).toEqual({ outcome: 'read' });
    expect(project.calls.map((c) => c.path)).toEqual([
      '/auth/v1/signup',
      '/functions/v1/read-label',
    ]);
    // No Content-Type: fetch sets it, with the form's boundary.
    expect(project.calls[1]!.headers).toEqual({
      apikey: KEY,
      Authorization: `Bearer ${store.saved!.accessToken}`,
    });
    expect(project.calls[1]!.body).toBe(sent);
  });

  it('renews once and sends the form again when the token is no good', async () => {
    let rejected = false;
    const project = fakeProject((call) => {
      if (call.path.startsWith('/auth/v1/token')) return newSession();
      if (!rejected) {
        rejected = true;
        return json({ message: 'Invalid JWT' }, 401);
      }
      return json({ ok: true });
    });
    const store = memoryStore({
      accessToken: 'stale',
      refreshToken: 'r',
      expiresAt: NOW / 1000 + 600,
    });
    const sent = form();
    expect(await api(project, store).callFunction('read-label', sent)).toEqual({ ok: true });
    expect(project.calls.map((c) => c.path)).toEqual([
      '/functions/v1/read-label',
      '/auth/v1/token?grant_type=refresh_token',
      '/functions/v1/read-label',
    ]);
    expect(project.calls[2]!.body).toBe(sent);
    expect(project.calls[2]!.headers.Authorization).toBe(`Bearer ${store.saved!.accessToken}`);
  });

  it('reports a limit with the project’s own message', async () => {
    const message = "You've reached the limit of 20 label reads a day. Try again in 3 hours.";
    const project = fakeProject((call) =>
      call.path === '/auth/v1/signup'
        ? newSession()
        : json({ code: 'PT429', message, details: '{"window":"day"}', hint: null }, 429),
    );
    const error = await api(project)
      .callFunction('read-label', form())
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ kind: 'limit', status: 429, message, detail: message });
  });

  it('reports a limit without a readable message in plain words', async () => {
    const project = fakeProject((call) =>
      call.path === '/auth/v1/signup'
        ? newSession()
        : new Response('Too Many Requests', { status: 429 }),
    );
    await expect(api(project).callFunction('read-label', form())).rejects.toMatchObject({
      kind: 'limit',
      message: 'You’ve reached the limit for now. Try again later.',
      detail: undefined,
    });
  });

  it('reports the function’s errors with their status and message', async () => {
    const project = fakeProject((call) =>
      call.path === '/auth/v1/signup'
        ? newSession()
        : json({ error: 'photo_too_large', message: 'Send a photo of at most 3.75 MB.' }, 413),
    );
    await expect(api(project).callFunction('read-label', form())).rejects.toMatchObject({
      kind: 'server',
      status: 413,
      detail: 'Send a photo of at most 3.75 MB.',
    });
  });

  it('waits as long as the call asks before giving up', async () => {
    const fetch = ((input: string | URL | Request, init?: RequestInit) =>
      String(input).endsWith('/auth/v1/signup')
        ? Promise.resolve(newSession())
        : new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          })) as typeof globalThis.fetch;
    const client = new Api({ url: URL_, key: KEY, fetch, store: memoryStore(), now: () => NOW });
    await expect(
      client.callFunction('read-label', form(), { timeoutMs: 10 }),
    ).rejects.toMatchObject({ kind: 'timeout' });
  });
});

describe('Api.deleteShopper', () => {
  const ID = '0b5b1a9e-4c1f-4a57-9d3e-3f1f6f0a7c11';
  const OTHER = '7d1e2c3b-0000-4000-8000-000000000002';
  const DELETE = '/functions/v1/delete-my-data';
  const REFRESH = '/auth/v1/token?grant_type=refresh_token';
  const token = (sub: string, n = 1) => `header.${btoa(JSON.stringify({ sub, n }))}.signature`;
  const session = (sub = ID, secondsLeft = 600): Session => ({
    accessToken: token(sub),
    refreshToken: 'r',
    expiresAt: NOW / 1000 + secondsLeft,
  });
  const issue = (sub: string, n?: number) =>
    json({ access_token: token(sub, n), refresh_token: 'r2', expires_at: NOW / 1000 + 3600 });
  const paths = (project: { calls: Call[] }) => project.calls.map((c) => c.path);

  it('asks as the shopper, then forgets the session, and the next call is someone new', async () => {
    const project = fakeProject((call) => {
      if (call.path === DELETE) return json({ deleted: true });
      if (call.path === '/auth/v1/signup') return issue(OTHER);
      return json({});
    });
    const store = memoryStore(session());
    const client = api(project, store);
    await expect(client.deleteShopper(ID)).resolves.toBe('deleted');
    expect(project.calls[0]!.headers.Authorization).toBe(`Bearer ${token(ID)}`);
    expect(project.calls[0]!.body).toEqual({});
    expect(store.saved).toBeNull();
    await expect(client.shopperId()).resolves.toBeNull();

    await client.rpc('lookup_product', { barcode: '1' });
    expect(paths(project)).toEqual([DELETE, '/auth/v1/signup', '/rest/v1/rpc/lookup_product']);
    await expect(client.shopperId()).resolves.toBe(OTHER);
    expect(store.saved?.accessToken).toBe(token(OTHER));
  });

  it('renews the same shopper’s session when it has to', async () => {
    for (const secondsLeft of [0, 600]) {
      const project = fakeProject((call) => {
        if (call.path === REFRESH) return issue(ID, 2);
        // The first token is only refused when it looked good.
        return call.headers.Authorization === `Bearer ${token(ID, 2)}`
          ? json({ deleted: true })
          : json({}, 401);
      });
      const store = memoryStore(session(ID, secondsLeft));
      await expect(api(project, store).deleteShopper(ID)).resolves.toBe('deleted');
      expect(paths(project)).toEqual(
        secondsLeft === 0 ? [REFRESH, DELETE] : [DELETE, REFRESH, DELETE],
      );
      expect(store.saved).toBeNull();
    }
  });

  it('never deletes a new, empty id instead when the shopper’s sign-in is refused', async () => {
    for (const secondsLeft of [0, 600]) {
      const project = fakeProject((call) => {
        if (call.path === REFRESH) return json({ error_code: 'refresh_token_not_found' }, 400);
        if (call.path === '/auth/v1/signup') return issue(OTHER);
        return call.headers.Authorization === `Bearer ${token(ID)}`
          ? json({}, 401)
          : json({ deleted: true });
      });
      const store = memoryStore(session(ID, secondsLeft));
      await expect(api(project, store).deleteShopper(ID)).resolves.toBe('unknown');
      expect(
        project.calls.filter(
          (c) => c.path === DELETE && c.headers.Authorization !== `Bearer ${token(ID)}`,
        ),
      ).toEqual([]);
      // The app carries on as the new one.
      expect(store.saved?.accessToken).toBe(token(OTHER));
    }
  });

  it('does nothing for an id that isn’t the phone’s any more', async () => {
    const project = fakeProject(() => json({ deleted: true }));
    const store = memoryStore(session(OTHER));
    await expect(api(project, store).deleteShopper(ID)).resolves.toBe('unknown');
    expect(project.calls).toEqual([]);
    expect(store.saved).toEqual(session(OTHER));
  });

  it.each([
    ['there’s no signal', () => Promise.reject(new TypeError('fetch failed')), 'offline'],
    [
      'it stops partway',
      () => json({ error: 'not_finished', message: 'Try again in a moment.' }, 502),
      'server',
    ],
    ['the function isn’t there yet', () => json({ message: 'Not found' }, 404), 'server'],
    ['the answer doesn’t say it’s done', () => json({ deleted: false }), 'server'],
    ['the answer is empty', () => json(null), 'server'],
  ])('keeps the session when %s, so trying again can finish it', async (_, answer, kind) => {
    let broken = true;
    const project = fakeProject(() => (broken ? answer() : json({ deleted: true })));
    const store = memoryStore(session());
    const client = api(project, store);
    await expect(client.deleteShopper(ID)).rejects.toMatchObject({ kind });
    expect(store.saved).toEqual(session());
    await expect(client.shopperId()).resolves.toBe(ID);

    broken = false;
    await expect(client.deleteShopper(ID)).resolves.toBe('deleted');
    expect(store.saved).toBeNull();
  });

  it('starts afresh even when the phone can’t forget the old session', async () => {
    const project = fakeProject((call) =>
      call.path === DELETE ? json({ deleted: true }) : issue(OTHER),
    );
    const store = { ...memoryStore(session()), clear: () => Promise.reject(new Error('full')) };
    const client = api(project, store);
    await expect(client.deleteShopper(ID)).resolves.toBe('deleted');
    // The copy left on the phone isn't shown as the phone's ID.
    await expect(client.shopperId()).resolves.toBeNull();
    await client.signIn();
    await expect(client.shopperId()).resolves.toBe(OTHER);
    // The new session has been saved over it, so there's nothing left to clear.
    await expect(client.clearForgottenSession()).resolves.toBeUndefined();
  });

  it('tries again to remove a forgotten session the phone kept, and says if it still can’t', async () => {
    const project = fakeProject(() => json({ deleted: true }));
    let broken = true;
    const inner = memoryStore(session());
    const store = {
      ...inner,
      clear: () => (broken ? Promise.reject(new Error('full')) : inner.clear()),
    };
    const client = api(project, store);
    await expect(client.deleteShopper(ID)).resolves.toBe('deleted');
    expect(inner.saved).toEqual(session());

    await expect(client.clearForgottenSession()).rejects.toThrow('full');
    broken = false;
    await client.clearForgottenSession();
    expect(inner.saved).toBeNull();
    await expect(client.shopperId()).resolves.toBeNull();
  });

  it('never removes a new session saved while it tries again', async () => {
    const project = fakeProject((call) =>
      call.path === DELETE ? json({ deleted: true }) : issue(OTHER),
    );
    let broken = true;
    let finish: () => void = () => {};
    const inner = memoryStore(session());
    const store = {
      ...inner,
      clear: () =>
        broken
          ? Promise.reject(new Error('full'))
          : new Promise<void>((resolve) => (finish = resolve)).then(() => inner.clear()),
    };
    const client = api(project, store);
    await client.deleteShopper(ID);
    broken = false;
    // The old copy is being removed, slowly, when a new sign-in starts.
    const clearing = client.clearForgottenSession();
    const signingIn = client.signIn();
    await new Promise((resolve) => setTimeout(resolve, 0));
    finish();
    await Promise.all([clearing, signingIn]);
    expect(inner.saved?.accessToken).toBe(token(OTHER));
  });

  it('has nothing to clear when the phone forgot the session', async () => {
    const project = fakeProject(() => json({ deleted: true }));
    const store = { ...memoryStore(session()), clear: vi.fn(async () => {}) };
    const client = api(project, store);
    await client.deleteShopper(ID);
    await client.clearForgottenSession();
    expect(store.clear).toHaveBeenCalledTimes(1);
  });

  it('leaves alone a session that has taken the old one’s place', async () => {
    // While the deletion runs, another call finds the sign-in gone and signs up again.
    let finish: (answer: Response) => void = () => {};
    const project = fakeProject((call) => {
      if (call.path === DELETE) return new Promise((resolve) => (finish = resolve));
      if (call.path === REFRESH) return json({}, 400);
      if (call.path === '/auth/v1/signup') return issue(OTHER);
      return call.headers.Authorization === `Bearer ${token(ID)}` ? json({}, 401) : json({});
    });
    const store = memoryStore(session());
    const client = api(project, store);
    const deleting = client.deleteShopper(ID);
    await client.rpc('lookup_product', { barcode: '1' });
    finish(json({ deleted: true }));
    await expect(deleting).resolves.toBe('deleted');
    expect(store.saved?.accessToken).toBe(token(OTHER));
    await expect(client.shopperId()).resolves.toBe(OTHER);
  });
});
