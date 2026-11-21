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
  /** How long to wait for an answer before treating the phone as offline. */
  timeoutMs?: number;
}

/**
 * - `offline`: no answer, from no signal or a timeout.
 * - `server`: the project answered with an error.
 * - `limit`: the shopper is over a limit (HTTP 429), such as the hourly label reads. The message
 *   is the project's own, ready to show.
 * - `config`: the app was built without the project URL or key.
 */
export type ApiErrorKind = 'offline' | 'server' | 'limit' | 'config';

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
const LIMIT_MESSAGE = 'You’ve reached the limit for now. Try again later.';

export class Api {
  readonly #options: ApiOptions;
  /** `undefined` until the saved session has been read. */
  #session: Session | null | undefined;
  /** A sign-in or renewal in progress, which other calls wait for instead of starting their own. */
  #pending: Promise<Session> | undefined;

  constructor(options: ApiOptions) {
    this.#options = options;
  }

  /** Makes sure there's a session, so the first scan doesn't wait for the sign-in. */
  async signIn(): Promise<void> {
    await this.#currentSession(false);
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
  async #asShopper(send: (accessToken: string) => Promise<Response>): Promise<Response> {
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
  async #readAnswer<T>(res: Response, name: string): Promise<T> {
    if (!res.ok) throw await this.#failure(res, name);
    try {
      return (await res.json()) as T;
    } catch {
      throw new ApiError('server', `${name} answered with something other than JSON`, res.status);
    }
  }

  async #failure(res: Response, what: string): Promise<ApiError> {
    const text = await res.text().catch(() => '');
    const detail = messageIn(text);
    if (res.status === 429) return new ApiError('limit', detail ?? LIMIT_MESSAGE, 429, detail);
    return new ApiError('server', `${what} failed with ${res.status}: ${text}`, res.status, detail);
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
    await this.#options.store.save(next);
    return next;
  }

  /** A renewed session, or null when the project refuses the refresh token. */
  async #refresh(session: Session): Promise<Session | null> {
    const res = await this.#post('/auth/v1/token?grant_type=refresh_token', {
      refresh_token: session.refreshToken,
    });
    if (res.status >= 400 && res.status < 500) return null;
    return this.#readSession(res, 'Renewing the session');
  }

  async #signUp(): Promise<Session> {
    const res = await this.#post('/auth/v1/signup', {});
    return this.#readSession(res, 'Signing in');
  }

  async #readSession(res: Response, what: string): Promise<Session> {
    if (!res.ok) {
      throw new ApiError(
        'server',
        `${what} failed with ${res.status}: ${await res.text()}`,
        res.status,
      );
    }
    const body = (await res.json()) as {
      access_token?: unknown;
      refresh_token?: unknown;
      expires_at?: unknown;
      expires_in?: unknown;
    };
    if (typeof body.access_token !== 'string' || typeof body.refresh_token !== 'string') {
      throw new ApiError('server', `${what} returned no session`, res.status);
    }
    const expiresAt =
      typeof body.expires_at === 'number'
        ? body.expires_at
        : this.#now() / 1000 + (typeof body.expires_in === 'number' ? body.expires_in : 0);
    return { accessToken: body.access_token, refreshToken: body.refresh_token, expiresAt };
  }

  #post(path: string, body: unknown, accessToken?: string): Promise<Response> {
    return this.#send(
      path,
      { 'Content-Type': 'application/json' },
      JSON.stringify(body),
      accessToken,
    );
  }

  async #send(
    path: string,
    headers: Record<string, string>,
    body: string | FormData,
    accessToken?: string,
    timeoutMs = this.#options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  ): Promise<Response> {
    const { url, key, fetch } = this.#options;
    if (!url || !key) {
      throw new ApiError('config', 'The app was built without the Supabase URL or key');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(`${url.replace(/\/$/, '')}${path}`, {
        method: 'POST',
        headers: {
          apikey: key,
          ...headers,
          ...(accessToken !== undefined && { Authorization: `Bearer ${accessToken}` }),
        },
        body,
        signal: controller.signal,
      });
    } catch (error) {
      throw new ApiError('offline', `No answer from the server: ${String(error)}`);
    } finally {
      clearTimeout(timer);
    }
  }

  #now(): number {
    return (this.#options.now ?? Date.now)();
  }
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
