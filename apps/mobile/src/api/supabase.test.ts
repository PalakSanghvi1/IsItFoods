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
      body: JSON.parse(String(init?.body)),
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

  it('reports a slow server as offline', async () => {
    const fetch = ((_: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      })) as typeof globalThis.fetch;
    const client = new Api({ url: URL_, key: KEY, fetch, store: memoryStore(), timeoutMs: 10 });
    await expect(client.rpc('lookup_product', { barcode: '1' })).rejects.toMatchObject({
      kind: 'offline',
    });
  });

  it('reports a server error with its status', async () => {
    const project = fakeProject((call) =>
      call.path === '/auth/v1/signup' ? newSession() : json({ message: 'bad barcode' }, 400),
    );
    const error = await api(project)
      .rpc('lookup_product', { barcode: 'x' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ kind: 'server', status: 400 });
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
