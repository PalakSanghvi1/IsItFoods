/**
 * The label-reading function's calls to Supabase, over its REST APIs:
 * - the AI quota, as the signed-in shopper, so their own limits apply
 * - the photo upload, the read log and confirming a read (confirm_label_read), with the service
 *   role, which is the only role that can write them
 *
 * Plain fetch, so it runs in Node (scripts/check-label-reading.ts runs it against a local
 * Supabase in CI) and in Deno.
 */
import type { ConfirmResult, Deps, LabelReadLog } from './handler.ts';

export interface SupabaseEnv {
  /** The project's URL, like http://127.0.0.1:54321. */
  url: string;
  /** The service role key: a legacy JWT, or a new sb_secret_ key. */
  serviceKey: string;
  /** The public key, for shoppers whose request doesn't carry its own. */
  anonKey?: string;
}

export const PHOTO_BUCKET = 'label-photos';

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

export function supabaseDeps(
  env: SupabaseEnv,
): Pick<Deps, 'useQuota' | 'uploadPhoto' | 'logRead' | 'verifyShopper' | 'confirmRead'> {
  // A new secret key goes only in the apikey header; a legacy JWT goes in both.
  const service: Record<string, string> =
    env.serviceKey.split('.').length === 3
      ? { apikey: env.serviceKey, Authorization: `Bearer ${env.serviceKey}` }
      : { apikey: env.serviceKey };

  async function post(path: string, headers: Record<string, string>, body: string | Blob) {
    const res = await fetch(`${env.url}${path}`, { method: 'POST', headers, body });
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status} ${await res.text()}`);
    return res;
  }

  return {
    async useQuota(req) {
      const res = await fetch(`${env.url}/rest/v1/rpc/use_ai_quota`, {
        method: 'POST',
        headers: {
          apikey: req.headers.get('apikey') ?? env.anonKey ?? '',
          ...(req.headers.get('Authorization')
            ? { Authorization: req.headers.get('Authorization')! }
            : {}),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'read_label' }),
      });
      if (res.ok) return { ok: true, quota: (await res.json()) as Record<string, unknown> };
      // A refusal (HTTP 429 over a limit, 401 without a session) goes back to the app as it is.
      return {
        ok: false,
        response: new Response(await res.text(), {
          status: res.status,
          headers: { 'Content-Type': res.headers.get('Content-Type') ?? 'application/json' },
        }),
      };
    },

    async uploadPhoto(path, bytes, mediaType) {
      await post(
        `/storage/v1/object/${PHOTO_BUCKET}/${path}`,
        { ...service, 'Content-Type': mediaType, 'x-upsert': 'false' },
        new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mediaType }),
      );
    },

    async logRead(row: LabelReadLog) {
      const res = await post(
        '/rest/v1/label_reads?select=id',
        { ...service, 'Content-Type': 'application/json', Prefer: 'return=representation' },
        JSON.stringify(row),
      );
      const id = ((await res.json()) as { id?: unknown }[])[0]?.id;
      if (typeof id !== 'string') throw new Error('/rest/v1/label_reads: no id came back');
      return id;
    },

    async verifyShopper(req) {
      const authorization = req.headers.get('Authorization');
      if (!authorization) return null;
      const res = await fetch(`${env.url}/auth/v1/user`, {
        headers: {
          apikey: req.headers.get('apikey') ?? env.anonKey ?? '',
          Authorization: authorization,
        },
      });
      // 401 or 403: no valid session. Anything else unexpected is an error.
      if (res.status === 401 || res.status === 403) return null;
      if (!res.ok) throw new Error(`/auth/v1/user: HTTP ${res.status} ${await res.text()}`);
      const user = (await res.json()) as { id?: unknown; is_anonymous?: unknown };
      return typeof user.id === 'string' ? user.id : null;
    },

    async confirmRead(readId, shopper): Promise<ConfirmResult> {
      const res = await fetch(`${env.url}/rest/v1/rpc/confirm_label_read`, {
        method: 'POST',
        headers: { ...service, 'Content-Type': 'application/json' },
        body: JSON.stringify({ read_id: readId, shopper }),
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
    },
  };
}
