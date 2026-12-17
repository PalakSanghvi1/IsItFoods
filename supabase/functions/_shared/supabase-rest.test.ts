import { afterEach, describe, expect, it, vi } from 'vitest';
import { budgetRest, BudgetUnchecked } from './pre-check-rest.ts';
import {
  checkSession,
  deletePhotos,
  serviceRpc,
  settleAiSpend,
  useAiQuota,
  verifyShopper,
} from './supabase-rest.ts';

const ENV = { url: 'https://project.supabase.co', serviceKey: 'service-key', anonKey: 'anon-key' };

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

/** Stands in for the network: each call gets the answer for its URL, and is kept. */
function network(answer: (url: URL) => Response) {
  const sent: { path: string; init: RequestInit }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = new URL(String(input));
      sent.push({ path: url.pathname, init });
      return answer(url);
    }),
  );
  return sent;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('useAiQuota', () => {
  const shopper = () =>
    new Request('http://localhost/x', { headers: { Authorization: 'Bearer token' } });
  const answers = (budget: () => Response) =>
    network((url) =>
      url.pathname.endsWith('/use_ai_quota')
        ? json({ remaining_this_hour: 19, use_id: 'use-1' })
        : budget(),
    );

  it('uses the shopper’s quota with their session, then reserves the run with the service role', async () => {
    const sent = answers(() => json({ ok: true, spend_id: 'spend-1', reserved_usd: 0.2 }));
    await expect(useAiQuota(ENV, shopper(), 'read_label')).resolves.toEqual({
      ok: true,
      quota: { remaining_this_hour: 19 },
      spendId: 'spend-1',
    });
    expect(sent.map((s) => s.path)).toEqual([
      '/rest/v1/rpc/use_ai_quota',
      '/rest/v1/rpc/reserve_ai_budget',
    ]);
    expect((sent[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer token');
    expect((sent[1]!.init.headers as Record<string, string>).apikey).toBe('service-key');
    // The shopper's use is given back if the budget refuses.
    expect(JSON.parse(sent[1]!.init.body as string)).toEqual({
      action: 'read_label',
      give_back: 'use-1',
    });
  });

  it('gives back the shopper’s own refusal as it is, without touching the budget', async () => {
    const sent = network(() => new Response('{"message":"limit"}', { status: 429 }));
    const answer = await useAiQuota(ENV, shopper(), 'read_label');
    expect(answer.ok).toBe(false);
    if (!answer.ok) {
      expect(answer.response.status).toBe(429);
      expect(await answer.response.text()).toBe('{"message":"limit"}');
    }
    expect(sent).toHaveLength(1);
  });

  it('refuses with HTTP 429, in the same shape, when the budget is spent', async () => {
    const details = {
      action: 'read_label',
      limit: null,
      window: 'day',
      scope: 'everyone',
      retry_after_seconds: 7200,
    };
    const message =
      'We’ve reached today’s limit of label reads for everyone. Try again in 2 hours.';
    answers(() => json({ ok: false, message, details }));
    const answer = await useAiQuota(ENV, shopper(), 'read_label');
    expect(answer.ok).toBe(false);
    if (!answer.ok) {
      expect(answer.response.status).toBe(429);
      expect(await answer.response.json()).toEqual({
        code: 'PT429',
        details: JSON.stringify(details),
        hint: null,
        message,
      });
    }
  });

  /** A database that counts the shopper's uses as use_ai_quota and give_back_ai_use would. */
  function counting(budget: () => Response | Promise<Response>) {
    let uses = 0;
    const sent = network(() => new Response(null, { status: 500 }));
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init: RequestInit = {}) => {
        const path = new URL(String(input)).pathname;
        sent.push({ path, init });
        if (path.endsWith('/use_ai_quota')) {
          uses++;
          return json({ remaining_this_hour: 19, use_id: 'use-1' });
        }
        if (path.endsWith('/give_back_ai_use')) {
          uses--;
          return json(true);
        }
        return budget();
      }),
    );
    return { sent, uses: () => uses };
  }

  it.each([
    ['the budget can’t be reached', () => Promise.reject(new TypeError('fetch failed'))],
    ['the database errs', () => new Response('{"code":"PGRST002"}', { status: 503 })],
    ['the database isn’t migrated', () => new Response('{"code":"PGRST202"}', { status: 404 })],
    ['it answers neither a run nor a refusal', () => json({ ok: true })],
  ])(
    'refuses when %s, as no AI call goes out unchecked, and gives back the shopper’s use',
    async (_, budget) => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const db = counting(budget);
      const answer = await useAiQuota(ENV, shopper(), 'read_label');
      expect(answer.ok).toBe(false);
      if (!answer.ok) expect(answer.response.status).toBe(503);
      expect(db.uses()).toBe(0);
      const giveBack = db.sent.find((s) => s.path.endsWith('/give_back_ai_use'))!;
      expect(JSON.parse(giveBack.init.body as string)).toEqual({ use_id: 'use-1' });
      expect((giveBack.init.headers as Record<string, string>).apikey).toBe('service-key');
    },
  );

  it('leaves giving back a refused use to the database, which does it with the refusal', async () => {
    const db = counting(() => json({ ok: false, message: 'Try again in 2 hours.', details: {} }));
    const answer = await useAiQuota(ENV, shopper(), 'read_label');
    expect(answer.ok).toBe(false);
    expect(db.sent.some((s) => s.path.endsWith('/give_back_ai_use'))).toBe(false);
  });
});

describe('budgetRest, for a pre-check that reserves when its run starts', () => {
  it('answers the run reserved', async () => {
    network(() => json({ ok: true, spend_id: 'spend-1', reserved_usd: 0.2 }));
    await expect(budgetRest(ENV, 'check_submission').reserve()).resolves.toBe('spend-1');
  });

  it('answers null only when the budget says no', async () => {
    network(() => json({ ok: false, message: 'Try again in 2 hours.', details: {} }));
    await expect(budgetRest(ENV, 'check_submission').reserve()).resolves.toBeNull();
  });

  it.each([
    ['the call fails', () => Promise.reject(new TypeError('fetch failed'))],
    ['the database errs', () => new Response('{"code":"P0001"}', { status: 400 })],
  ])('throws when %s: that isn’t a spent budget', async (_, answer) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(answer));
    await expect(budgetRest(ENV, 'check_submission').reserve()).rejects.toBeInstanceOf(
      BudgetUnchecked,
    );
  });
});

describe('serviceRpc', () => {
  it('takes a function that answers nothing: PostgREST says 204, with no body', async () => {
    network(() => new Response(null, { status: 204 }));
    await expect(serviceRpc(ENV, 'anything', {})).resolves.toEqual({ ok: true, result: null });
  });
});

describe('settleAiSpend', () => {
  it('records what a run cost, rounded to the millionth, without complaint', async () => {
    const sent = network(() => json(true));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await settleAiSpend(ENV, 'spend-1', 0.0013 + 0.0137);
    expect(sent[0]!.path).toBe('/rest/v1/rpc/settle_ai_spend');
    expect(JSON.parse(sent[0]!.init.body as string)).toEqual({
      spend_id: 'spend-1',
      cost_usd: 0.015,
    });
    expect(log).not.toHaveBeenCalled();
  });

  it('never throws when the database can’t be reached', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new Error('down'))),
    );
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(settleAiSpend(ENV, 'spend-1', 0.01)).resolves.toBeUndefined();
    expect(log).toHaveBeenCalled();
  });
});

describe('checkSession', () => {
  const asks = (headers: Record<string, string> = { Authorization: 'Bearer token' }) =>
    new Request('http://localhost/x', { method: 'POST', headers });
  // Supabase Auth's errors, as it answers without an API version header.
  const refusal = (code: string) => () =>
    new Response(JSON.stringify({ code: 403, error_code: code, msg: 'Refused' }), { status: 403 });

  it('gives the id Supabase Auth has for the token', async () => {
    const sent = network(() => json({ id: 'shopper-1' }));
    await expect(checkSession(ENV, asks())).resolves.toEqual({ id: 'shopper-1' });
    expect(sent[0]!.path).toBe('/auth/v1/user');
    expect((sent[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer token');
    await expect(verifyShopper(ENV, asks())).resolves.toBe('shopper-1');
  });

  it('tells a token whose user is gone from one that’s no good', async () => {
    network(refusal('user_not_found'));
    await expect(checkSession(ENV, asks())).resolves.toBe('deleted');
    await expect(verifyShopper(ENV, asks())).resolves.toBeNull();
    for (const code of ['bad_jwt', 'session_not_found', 'user_banned']) {
      network(refusal(code));
      await expect(checkSession(ENV, asks())).resolves.toBeNull();
    }
    network(() => new Response('<html>Forbidden</html>', { status: 403 }));
    await expect(checkSession(ENV, asks())).resolves.toBeNull();
  });

  it('is nobody without a token, and an error when Supabase Auth is down', async () => {
    const sent = network(() => new Response('down', { status: 503 }));
    await expect(checkSession(ENV, asks({}))).resolves.toBeNull();
    expect(sent).toEqual([]);
    await expect(checkSession(ENV, asks())).rejects.toThrow('HTTP 503');
  });
});

describe('deletePhotos', () => {
  it('asks the Storage API for a bucket’s photos, and gives the ones it deleted', async () => {
    const sent = network(() => json([{ name: 'a.jpg' }]));
    await expect(deletePhotos(ENV, 'evidence-photos', ['a.jpg', 'gone.jpg'])).resolves.toEqual([
      'a.jpg',
    ]);
    expect(sent[0]!.path).toBe('/storage/v1/object/evidence-photos');
    expect(sent[0]!.init.method).toBe('DELETE');
    expect(JSON.parse(sent[0]!.init.body as string)).toEqual({ prefixes: ['a.jpg', 'gone.jpg'] });
  });

  it('throws when it refuses', async () => {
    network(() => new Response('no', { status: 500 }));
    await expect(deletePhotos(ENV, 'label-photos', ['a.jpg'])).rejects.toThrow('HTTP 500');
  });
});
