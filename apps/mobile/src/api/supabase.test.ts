import { describe, expect, it } from 'vitest';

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
