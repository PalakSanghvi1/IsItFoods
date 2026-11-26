import { afterEach, describe, expect, it, vi } from 'vitest';
import { serviceRpc, settleAiSpend, useAiQuota } from './supabase-rest.ts';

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

  it.each([
    ['the budget can’t be reached', () => new Response('{"code":"PGRST002"}', { status: 503 })],
    ['the database isn’t migrated', () => new Response('{"code":"PGRST202"}', { status: 404 })],
  ])('refuses when %s: no AI call goes out unchecked', async (_, budget) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    answers(budget);
    const answer = await useAiQuota(ENV, shopper(), 'read_label');
    expect(answer.ok).toBe(false);
    if (!answer.ok) expect(answer.response.status).toBe(503);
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
