/**
 * What the Edge Functions share for calling Supabase over its REST APIs: the service role's key
 * and headers, checking the shopper's token with Supabase Auth, the AI quota as the shopper, and
 * database functions called with the service role.
 *
 * Plain fetch, so it runs in Node (the scripts/check-*.ts checks run the handlers against a local
 * Supabase in CI) and in Deno.
 */

export interface SupabaseEnv {
  /** The project's URL, like http://127.0.0.1:54321. */
  url: string;
  /** The service role key: a legacy JWT, or a new sb_secret_ key. */
  serviceKey: string;
  /** The public key, for shoppers whose request doesn't carry its own. */
  anonKey?: string;
}

/**
 * use_ai_quota's answer, once the use is reserved from the daily budget: what's left, and the use's
 * id to settle it with (settleAiUse) once Claude has answered. Or the refusal to return to the app
 * as it is.
 */
export type QuotaResult =
  { ok: true; quota: Record<string, unknown>; useId: string } | { ok: false; response: Response };

/** A database function's answer: its JSON, or the database's error code and message. */
export type RpcResult =
  { ok: true; result: unknown } | { ok: false; code: string | null; message: string };

/** The service role key from the function's environment: the legacy one, or the new default secret key. */
export function serviceKeyFrom(env: (name: string) => string | undefined): string | undefined {
  const legacy = env('SUPABASE_SERVICE_ROLE_KEY');
  if (legacy) return legacy;
  const keys = env('SUPABASE_SECRET_KEYS');
  if (!keys) return undefined;
  try {
    const parsed = JSON.parse(keys) as Record<string, string>;
    return parsed.default ?? Object.values(parsed)[0];
  } catch {
    return undefined;
  }
}

/** Headers that act as the service role. A new secret key goes only in the apikey header; a legacy JWT goes in both. */
export function serviceHeaders(serviceKey: string): Record<string, string> {
  return serviceKey.split('.').length === 3
    ? { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` }
    : { apikey: serviceKey };
}

/** The headers that act as the shopper who sent the request. */
function shopperHeaders(env: SupabaseEnv, req: Request): Record<string, string> {
  const authorization = req.headers.get('Authorization');
  return {
    apikey: req.headers.get('apikey') ?? env.anonKey ?? '',
    ...(authorization ? { Authorization: authorization } : {}),
  };
}

/**
 * The signed-in shopper's id, checked with Supabase Auth (GET /auth/v1/user), or null without a
 * valid session. A function that acts for the shopper with the service role checks the token
 * itself rather than only trusting the gateway.
 */
export async function verifyShopper(env: SupabaseEnv, req: Request): Promise<string | null> {
  if (!req.headers.get('Authorization')) return null;
  const res = await fetch(`${env.url}/auth/v1/user`, { headers: shopperHeaders(env, req) });
  // 401 or 403: no valid session. Anything else unexpected is an error.
  if (res.status === 401 || res.status === 403) return null;
  if (!res.ok) throw new Error(`/auth/v1/user: HTTP ${res.status} ${await res.text()}`);
  const user = (await res.json()) as { id?: unknown };
  return typeof user.id === 'string' ? user.id : null;
}

/**
 * Records one use of an AI feature as the signed-in shopper (use_ai_quota), so their own limits
 * apply, then reserves what it can cost from the daily budget across all shoppers
 * (reserve_ai_budget, with the service role, so a shopper can't use up the budget themselves). With
 * a request id, sending that request again doesn't use either again.
 *
 * A refusal from either is HTTP 429 with the same body: PostgREST's error, whose message the app
 * shows as it is, and whose details say the wait. Anything else that stops the budget being checked
 * refuses too, since no AI call goes out without it.
 */
export async function useAiQuota(
  env: SupabaseEnv,
  req: Request,
  action: string,
  requestId?: string,
): Promise<QuotaResult> {
  const res = await fetch(`${env.url}/rest/v1/rpc/use_ai_quota`, {
    method: 'POST',
    headers: { ...shopperHeaders(env, req), 'Content-Type': 'application/json' },
    body: JSON.stringify(requestId === undefined ? { action } : { action, request_id: requestId }),
  });
  if (!res.ok) {
    // A refusal (HTTP 429 over a limit, 401 without a session) goes back to the app as it is.
    return {
      ok: false,
      response: new Response(await res.text(), {
        status: res.status,
        headers: { 'Content-Type': res.headers.get('Content-Type') ?? 'application/json' },
      }),
    };
  }
  const { use_id: useId, ...quota } = (await res.json()) as Record<string, unknown>;
  if (typeof useId !== 'string') {
    console.error('use_ai_quota answered without a use_id: is the database migrated?');
    return { ok: false, response: budgetUnchecked() };
  }

  let reserved: RpcResult;
  try {
    reserved = await serviceRpc(env, 'reserve_ai_budget', { use_id: useId });
  } catch (e) {
    console.error('Reserving from the AI budget failed:', e);
    return { ok: false, response: budgetUnchecked() };
  }
  if (!reserved.ok) {
    console.error('Reserving from the AI budget failed:', reserved.code, reserved.message);
    return { ok: false, response: budgetUnchecked() };
  }
  const answer = reserved.result as { ok?: unknown; message?: unknown; details?: unknown };
  if (answer.ok !== true) {
    // The same body PostgREST gives use_ai_quota's own refusals.
    return {
      ok: false,
      response: new Response(
        JSON.stringify({
          code: 'PT429',
          details: JSON.stringify(answer.details ?? null),
          hint: null,
          message: typeof answer.message === 'string' ? answer.message : 'Try again later.',
        }),
        { status: 429, headers: { 'Content-Type': 'application/json' } },
      ),
    };
  }
  return { ok: true, quota, useId };
}

function budgetUnchecked(): Response {
  return new Response(
    JSON.stringify({
      error: 'quota_failed',
      message: "Couldn't check the limits right now. Try again in a moment.",
    }),
    { status: 503, headers: { 'Content-Type': 'application/json' } },
  );
}

/**
 * Records what a reserved use really cost once Claude has answered (settle_ai_use), so the daily
 * budget counts that instead of the most it could have cost. Never throws: the use then keeps its
 * reservation, which only counts against the budget for more than it cost.
 */
export async function settleAiUse(env: SupabaseEnv, useId: string, costUsd: number): Promise<void> {
  try {
    const answer = await serviceRpc(env, 'settle_ai_use', {
      use_id: useId,
      cost_usd: Number(costUsd.toFixed(6)),
    });
    if (!answer.ok) console.error('Settling an AI use failed:', answer.code, answer.message);
  } catch (e) {
    console.error('Settling an AI use failed:', e);
  }
}

/** Calls a database function without arguments as the caller, with their session and their rights. */
export async function rpcAsCaller(env: SupabaseEnv, req: Request, name: string): Promise<unknown> {
  const res = await fetch(`${env.url}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { ...shopperHeaders(env, req), 'Content-Type': 'application/json' },
    body: '{}',
  });
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  return (await res.json()) as unknown;
}

/** Rows read with the service role. `path` starts at /rest/v1/. */
export async function serviceGet<T>(env: SupabaseEnv, path: string): Promise<T> {
  const res = await fetch(`${env.url}${path}`, { headers: serviceHeaders(env.serviceKey) });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

/**
 * Every row, a page at a time, with the service role: PostgREST answers at most its max-rows
 * (1,000 on Supabase) at once, and a rule left out could be the one that matters. Pages until it
 * has the total that Content-Range gives, or an empty page if it gives none.
 */
export async function serviceGetAll<T>(env: SupabaseEnv, path: string): Promise<T[]> {
  const rows: T[] = [];
  for (;;) {
    const res = await fetch(`${env.url}${path}&offset=${rows.length}`, {
      headers: { ...serviceHeaders(env.serviceKey), Prefer: 'count=exact' },
    });
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status} ${await res.text()}`);
    const page = (await res.json()) as T[];
    rows.push(...page);
    const total = Number(res.headers.get('Content-Range')?.split('/')[1] ?? Number.NaN);
    if (page.length === 0 || rows.length >= total) return rows;
  }
}

/** Calls a database function with the service role. Throws only when the database can't be reached. */
export async function serviceRpc(
  env: SupabaseEnv,
  name: string,
  args: Record<string, unknown>,
): Promise<RpcResult> {
  const res = await fetch(`${env.url}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { ...serviceHeaders(env.serviceKey), 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  const text = await res.text();
  if (res.ok) return { ok: true, result: JSON.parse(text) as unknown };
  // PostgREST answers an error with its SQLSTATE in `code`, and the message in `message`.
  let body: { code?: unknown; message?: unknown } = {};
  try {
    body = (JSON.parse(text) as typeof body | null) ?? {};
  } catch {
    // Not JSON, like a gateway error: the text is the message.
  }
  return {
    ok: false,
    code: typeof body.code === 'string' ? body.code : null,
    message: typeof body.message === 'string' ? body.message : `HTTP ${res.status} ${text}`,
  };
}
