/**
 * The app's connection to the Supabase project: anonymous sign-in, and calls to database functions
 * and Edge Functions as the signed-in shopper, over plain HTTP. Every install signs in anonymously
 * in the background; nothing is readable without a session.
 *
 * The network and the place the session is kept are passed in, so the tests run this in Node.
 */

export interface Session {
  accessToken: string;
  refreshToken: string;
  /** When the access token stops working, in seconds since 1970. */
  expiresAt: number;
}

export interface SessionStore {
  load(): Promise<Session | null>;
  save(session: Session): Promise<void>;
  /** Forgets the saved session. */
  clear(): Promise<void>;
}

export interface ApiOptions {
  /** The project URL, e.g. https://<ref>.supabase.co. */
  url: string;
  /** The publishable key. It's public: row-level security decides what a session can read. */
  key: string;
  fetch: typeof fetch;
  store: SessionStore;
  /** Milliseconds since 1970. */
  now?: () => number;
  /** How long to wait for a whole answer before giving up on it. */
  timeoutMs?: number;
}

/**
 * - `offline`: the connection failed: no signal, a connection lost while answering, or the server
 *   couldn't be reached.
 * - `timeout`: no whole answer in time, which a weak signal usually causes.
 * - `request`: the request couldn't be sent, for a reason other than the network, such as fetch
 *   refusing a form part it can't send. A bug in the app, so it isn't reported as no connection.
 * - `server`: the project answered with an error.
 * - `limit`: the shopper is over a limit (HTTP 429), such as the hourly label reads. The message
 *   is the project's own, ready to show.
 * - `config`: the app was built without the project URL or key.
 */
export type ApiErrorKind = 'offline' | 'timeout' | 'request' | 'server' | 'limit' | 'config';

export class ApiError extends Error {
  constructor(
    readonly kind: ApiErrorKind,
    message: string,
    readonly status?: number,
    /** The `message` the project's error body gave, when it gave a readable one. */
    readonly detail?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface CallFunctionOptions {
  /** How long to wait for the answer, for functions slower than the usual timeout. */
  timeoutMs?: number;
}

/** Renew the access token this long before it expires, so a call never races the expiry. */
const EXPIRY_MARGIN_SECONDS = 60;
const DEFAULT_TIMEOUT_MS = 15_000;
/** Deleting someone's photos can take a while, and waiting beats not knowing whether it's done. */
const DELETE_TIMEOUT_MS = 60_000;
const LIMIT_MESSAGE = 'You’ve reached the limit for now. Try again later.';

export class Api {
  readonly #options: ApiOptions;
  /** `undefined` until the saved session has been read. */
  #session: Session | null | undefined;
  /** A sign-in or renewal in progress, which other calls wait for instead of starting their own. */
  #pending: Promise<Session> | undefined;
  /** `deleteShopper` forgot the session, but the phone couldn't remove its copy. */
  #notCleared = false;
  /** That copy being removed now, which a new session's save waits for. */
  #clearing: Promise<void> | undefined;

  constructor(options: ApiOptions) {
    this.#options = options;
  }

  /** Makes sure there's a session, so the first scan doesn't wait for the sign-in. */
  async signIn(): Promise<void> {
    await this.#currentSession(false);
  }

  /**
   * The random id this install signed in with, for the shopper to give us when they ask what we have
   * from them. Null before the first sign-in. Never connects.
   */
  async shopperId(): Promise<string | null> {
    // Once known, even as none: a deleted shopper's copy the phone couldn't remove doesn't count.
    const session = this.#session !== undefined ? this.#session : await this.#options.store.load();
    return session ? userIdIn(session.accessToken) : null;
  }

  /**
   * Deletes everything our server has from this shopper (the `delete-my-data` Edge Function), then
   * forgets the session, so the next call signs in as someone new. `shopper` is the id they were shown.
   *
   * - `deleted`: the server said so. Anything else that goes wrong throws, and it may not be done:
   *   calling again finishes it.
   * - `unknown`: the server no longer accepts this id's sign-in, so nothing was deleted for it now. A
   *   deletion that finished leaves it so, and so can a sign-in that ended some other way. The app has
   *   a new id by then, and deleting that one instead would say "deleted" about the wrong data.
   */
  async deleteShopper(shopper: string): Promise<'deleted' | 'unknown'> {
    let session = await this.#currentSession(false);
    const ask = () =>
      this.#send(
        '/functions/v1/delete-my-data',
        { 'Content-Type': 'application/json' },
        '{}',
        session.accessToken,
        DELETE_TIMEOUT_MS,
      );
    if (userIdIn(session.accessToken) !== shopper) return 'unknown';
    let res = await ask();
    if (res.status === 401) {
      session = await this.#currentSession(true);
      if (userIdIn(session.accessToken) !== shopper) return 'unknown';
      res = await ask();
    }
    const answer = this.#readAnswer<{ deleted?: unknown } | null>(res, 'delete-my-data');
    if (answer?.deleted !== true) {
      throw new ApiError('server', 'delete-my-data answered without saying it’s done', res.status);
    }
    await this.#forget(shopper);
    return 'deleted';
  }

  /** Forgets this shopper's session, here and on the phone, unless another has taken its place. */
  async #forget(shopper: string): Promise<void> {
    // One being renewed right now would be saved again after this. It's refused, or someone new.
    await this.#pending?.catch(() => undefined);
    if (!this.#session || userIdIn(this.#session.accessToken) !== shopper) return;
    this.#session = null;
    // If the phone can't forget it, the next sign-in is saved over it, and starting over tries
    // again (`clearForgottenSession`), so a restart before then doesn't bring it back.
    try {
      await this.#options.store.clear();
      this.#notCleared = false;
    } catch {
      this.#notCleared = true;
    }
  }

  /**
   * Removes the copy of a session `deleteShopper` forgot but the phone couldn't remove, which would
   * otherwise come back after a restart. Rejects if it still can't. Does nothing when there's none,
   * or once a sign-in since has saved over it.
   */
  async clearForgottenSession(): Promise<void> {
    if (!this.#notCleared) return;
    // A sign-in under way saves its session when it's done: after this, not before.
    await this.#pending?.catch(() => undefined);
    if (this.#session) {
      this.#notCleared = false;
      return;
    }
    // A sign-in that starts now saves after this, so it isn't removed with the old one.
    const clearing = this.#options.store.clear();
    this.#clearing = clearing;
    try {
      await clearing;
      this.#notCleared = false;
    } finally {
      if (this.#clearing === clearing) this.#clearing = undefined;
    }
  }

  /** Calls a database function, like `lookup_product`, as the signed-in shopper. */
  async rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
    const res = await this.#asShopper((accessToken) =>
      this.#post(`/rest/v1/rpc/${name}`, args, accessToken),
    );
    return this.#readAnswer<T>(res, name);
  }

  /**
   * Calls an Edge Function, like `read-label`, as the signed-in shopper, with a multipart form.
   * The Content-Type is left to fetch, which adds the form's boundary.
   */
  async callFunction<T>(
    name: string,
    form: FormData,
    options: CallFunctionOptions = {},
  ): Promise<T> {
    const res = await this.#asShopper((accessToken) =>
      this.#send(`/functions/v1/${name}`, {}, form, accessToken, options.timeoutMs),
    );
    return this.#readAnswer<T>(res, name);
  }

  /** Sends a request with the shopper's access token, renewing it once if it's refused. */
  async #asShopper(send: (accessToken: string) => Promise<Answer>): Promise<Answer> {
    let session = await this.#currentSession(false);
    let res = await send(session.accessToken);
    if (res.status === 401) {
      // The token was revoked or expired early: renew once and try again.
      session = await this.#currentSession(true);
      res = await send(session.accessToken);
    }
    return res;
  }

  /** The answer's JSON, or an ApiError for an error status or a body that isn't JSON. */
  #readAnswer<T>(res: Answer, name: string): T {
    if (!res.ok) throw failure(res, name);
    try {
      return JSON.parse(res.text) as T;
    } catch {
      throw new ApiError('server', `${name} answered with something other than JSON`, res.status);
    }
  }

  #currentSession(renew: boolean): Promise<Session> {
    this.#pending ??= this.#establish(renew).finally(() => {
      this.#pending = undefined;
    });
    return this.#pending;
  }

  async #establish(renew: boolean): Promise<Session> {
    if (this.#session === undefined) this.#session = await this.#options.store.load();
    const current = this.#session;
    const now = this.#now() / 1000;
    if (current && !renew && current.expiresAt - EXPIRY_MARGIN_SECONDS > now) return current;

    let next: Session | null = null;
    if (current) next = await this.#refresh(current);
    // No session yet, or the project no longer accepts this one: start a new anonymous one.
    next ??= await this.#signUp();
    this.#session = next;
    await this.#clearing?.catch(() => undefined);
    await this.#options.store.save(next);
    return next;
  }

  /**
   * A renewed session, or null when the project refuses the refresh token. Too many requests (429)
   * isn't a refusal: a new session there would lose the shopper's id, and with it what's theirs.
   */
  async #refresh(session: Session): Promise<Session | null> {
    const res = await this.#post('/auth/v1/token?grant_type=refresh_token', {
      refresh_token: session.refreshToken,
    });
    if (res.status >= 400 && res.status < 500 && res.status !== 429) return null;
    return this.#readSession(res, 'Renewing the session');
  }

  async #signUp(): Promise<Session> {
    const res = await this.#post('/auth/v1/signup', {});
    return this.#readSession(res, 'Signing in');
  }

  #readSession(res: Answer, what: string): Session {
    if (!res.ok) {
      throw new ApiError('server', `${what} failed with ${res.status}: ${res.text}`, res.status);
    }
    let body: {
      access_token?: unknown;
      refresh_token?: unknown;
      expires_at?: unknown;
      expires_in?: unknown;
    } | null;
    try {
      body = JSON.parse(res.text) as typeof body;
    } catch {
      body = null;
    }
    if (typeof body?.access_token !== 'string' || typeof body.refresh_token !== 'string') {
      throw new ApiError('server', `${what} returned no session`, res.status);
    }
    const expiresAt =
      typeof body.expires_at === 'number'
        ? body.expires_at
        : this.#now() / 1000 + (typeof body.expires_in === 'number' ? body.expires_in : 0);
    return { accessToken: body.access_token, refreshToken: body.refresh_token, expiresAt };
  }

  #post(path: string, body: unknown, accessToken?: string): Promise<Answer> {
    return this.#send(
      path,
      { 'Content-Type': 'application/json' },
      JSON.stringify(body),
      accessToken,
    );
  }

  /**
   * Sends a request and reads the whole answer within the timeout, so a server that stalls, or a
   * connection lost partway through the answer, counts as a failed connection rather than as an
   * answer that isn't JSON.
   */
  async #send(
    path: string,
    headers: Record<string, string>,
    body: string | FormData,
    accessToken?: string,
    timeoutMs = this.#options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  ): Promise<Answer> {
    const { url, key, fetch } = this.#options;
    if (!url || !key) {
      throw new ApiError('config', 'The app was built without the Supabase URL or key');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let answered = false;
    try {
      const res = await fetch(`${url.replace(/\/$/, '')}${path}`, {
        method: 'POST',
        headers: {
          apikey: key,
          ...headers,
          ...(accessToken !== undefined && { Authorization: `Bearer ${accessToken}` }),
        },
        body,
        signal: controller.signal,
      });
      answered = true;
      return { status: res.status, ok: res.ok, text: await res.text() };
    } catch (error) {
      if (controller.signal.aborted) {
        throw new ApiError('timeout', `No whole answer within ${timeoutMs} ms: ${String(error)}`);
      }
      // Once the server has started answering, the request was sent: whatever stops the answer is
      // the connection. expo/fetch reports a connection lost then as a plain Error.
      if (answered || isConnectionFailure(error)) {
        throw new ApiError('offline', `No answer from the server: ${String(error)}`);
      }
      throw new ApiError('request', `The request couldn't be sent: ${String(error)}`);
    } finally {
      clearTimeout(timer);
    }
  }

  #now(): number {
    return (this.#options.now ?? Date.now)();
  }
}

/** The user's id in an access token (the `sub` claim of the JWT), or null when there's none. */
function userIdIn(accessToken: string): string | null {
  try {
    const payload = accessToken.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/');
    const { sub } = JSON.parse(atob(payload)) as { sub?: unknown };
    return typeof sub === 'string' && sub !== '' ? sub : null;
  } catch {
    return null;
  }
}

/** An answer from the project, read in full. */
interface Answer {
  status: number;
  ok: boolean;
  text: string;
}

function failure(res: Answer, what: string): ApiError {
  const detail = messageIn(res.text);
  if (res.status === 429) return new ApiError('limit', detail ?? LIMIT_MESSAGE, 429, detail);
  return new ApiError(
    'server',
    `${what} failed with ${res.status}: ${res.text}`,
    res.status,
    detail,
  );
}

/**
 * Whether fetch itself failed to reach the server. Expo SDK 58's fetch (expo/fetch) reports the
 * native request's failure (no internet, the connection lost, the server not found) as a
 * `FetchError`, whose message starts "fetch failed: " (expo/src/winter/fetch/FetchErrors.ts).
 * Node's fetch says "fetch failed", and React Native's older fetch "Network request failed".
 * Anything else was thrown before the request left the phone: expo/fetch throws plain errors
 * while building the request, such as "Unsupported FormDataPart implementation".
 */
export function isConnectionFailure(error: unknown): boolean {
  return error instanceof Error && /^(fetch failed\b|Network request failed$)/.test(error.message);
}

/** The `message` of a JSON error body, like PostgREST's and the Edge Functions', if it has one. */
function messageIn(text: string): string | undefined {
  try {
    const body = JSON.parse(text) as unknown;
    if (typeof body !== 'object' || body === null) return undefined;
    const message = (body as { message?: unknown }).message;
    return typeof message === 'string' && message.trim() !== '' ? message.trim() : undefined;
  } catch {
    return undefined;
  }
}
