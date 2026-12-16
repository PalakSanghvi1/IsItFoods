import { afterEach, describe, expect, it, vi } from 'vitest';
import { supabaseDeps } from './supabase-rest.ts';

const ENV = { url: 'https://project.supabase.co', serviceKey: 'service-key', anonKey: 'anon-key' };

const json = (body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json', ...headers },
  });

/** Stands in for the network: each call gets the answer for its URL. */
function network(answer: (url: URL, init: RequestInit) => Response) {
  const calls: URL[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = new URL(String(input));
      calls.push(url);
      return answer(url, init);
    }),
  );
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('loadSources', () => {
  it('reads every active rule, a page at a time, and counts each thing said once', async () => {
    // 2,500 active rules for lecithin, 1,000 a page as on Supabase. Only the last page says egg.
    const sets = [['plant', 'egg'], ['egg', 'plant'], ['plant']];
    // One says the maker uses both, which isn't the same as leaving both open.
    const rules = Array.from({ length: 2500 }, (_, i) => ({
      comes_from: i === 2499 ? ['egg'] : sets[i % 3]!,
      uses_all: i === 1500,
    }));
    const calls = network((url) => {
      if (url.pathname.endsWith('/ingredients')) {
        return json([{ always_contains: [], may_come_from: ['plant', 'egg'] }]);
      }
      if (url.pathname.endsWith('/diets')) return json([]);
      const offset = Number(url.searchParams.get('offset'));
      const page = rules.slice(offset, offset + 1000);
      return json(page, { 'Content-Range': `${offset}-${offset + page.length - 1}/2500` });
    });
    const sources = await supabaseDeps(ENV).loadSources('lecithin');
    const said = sources?.rules.map((r) => [[...r.comesFrom].sort().join(','), r.usesAll ?? false]);
    expect(said).toEqual([
      ['egg,plant', false],
      ['plant', false],
      ['egg,plant', true],
      ['egg', false],
    ]);
    const pages = calls.filter((u) => u.pathname.endsWith('/rules'));
    expect(pages.map((u) => u.searchParams.get('offset'))).toEqual(['0', '1000', '2000']);
    expect(pages.every((u) => u.searchParams.get('order') === 'id')).toBe(true);
  });

  it('keeps reading until an empty page when the total isn’t given', async () => {
    const calls = network((url) => {
      if (url.pathname.endsWith('/ingredients')) {
        return json([{ always_contains: [], may_come_from: ['plant', 'egg'] }]);
      }
      if (url.pathname.endsWith('/diets')) return json([]);
      return json(
        url.searchParams.get('offset') === '0' ? [{ comes_from: ['egg'], uses_all: false }] : [],
      );
    });
    const sources = await supabaseDeps(ENV).loadSources('lecithin');
    expect(sources?.rules).toEqual([{ comesFrom: ['egg'] }]);
    expect(calls.filter((u) => u.pathname.endsWith('/rules'))).toHaveLength(2);
  });
});

describe('uploadPhoto', () => {
  const photo = new Uint8Array([1, 2, 3]);

  it('never replaces a photo already there', async () => {
    let headers: Record<string, string> = {};
    network((_, init) => {
      headers = init.headers as Record<string, string>;
      return json({ Key: 'evidence-photos/a/b.jpg' });
    });
    await supabaseDeps(ENV).uploadPhoto('a/b.jpg', photo, 'image/jpeg');
    expect(headers['x-upsert']).toBeUndefined();
  });

  it('throws on any refusal, like a photo already there', async () => {
    for (const status of [400, 409, 500]) {
      network(() => new Response('{"error":"Duplicate"}', { status }));
      await expect(supabaseDeps(ENV).uploadPhoto('a/b.jpg', photo, 'image/jpeg')).rejects.toThrow(
        `HTTP ${status}`,
      );
    }
  });
});

describe('removePhoto', () => {
  it('does nothing when the photo isn’t there, in either form Storage uses', async () => {
    network(() => new Response('{"error":"not_found"}', { status: 404 }));
    await supabaseDeps(ENV).removePhoto('a/b.jpg');
    network(() => new Response('{"statusCode":"404","error":"not_found"}', { status: 400 }));
    await supabaseDeps(ENV).removePhoto('a/b.jpg');
  });

  it('throws on any other refusal', async () => {
    network(() => new Response('{"statusCode":"403"}', { status: 400 }));
    await expect(supabaseDeps(ENV).removePhoto('a/b.jpg')).rejects.toThrow('HTTP 400');
  });
});

describe('findStored', () => {
  it('asks for the shopper’s suggestion with the request id', async () => {
    const stored = {
      submission_id: 'sub-1',
      status: 'pending',
      direction: null,
      repeat: true,
      unused_photos: ['a/b/c.jpg'],
    };
    let body: unknown;
    const calls = network((_, init) => {
      body = JSON.parse(init.body as string);
      return json(stored);
    });
    await expect(supabaseDeps(ENV).findStored('shopper', 'request')).resolves.toEqual(stored);
    expect(calls[0]!.pathname).toBe('/rest/v1/rpc/stored_submission');
    expect(body).toEqual({ shopper: 'shopper', request_id: 'request' });

    network(() => json(null));
    await expect(supabaseDeps(ENV).findStored('shopper', 'request')).resolves.toBeNull();
  });

  it('throws when it can’t tell', async () => {
    network(() => new Response('{"code":"PGRST002","message":"schema cache"}', { status: 503 }));
    await expect(supabaseDeps(ENV).findStored('shopper', 'request')).rejects.toThrow('PGRST002');
  });
});

describe('useQuota', () => {
  it('uses the shopper’s quota, with their own session, once for the request', async () => {
    let sent: RequestInit = {};
    const calls = network((_, init) => {
      sent = init;
      return json({ remaining_this_hour: 9, use_id: 'use-1' });
    });
    const req = new Request('http://localhost/x', { headers: { Authorization: 'Bearer token' } });
    await expect(supabaseDeps(ENV).useQuota(req, 'request')).resolves.toEqual({
      ok: true,
      quota: { remaining_this_hour: 9 },
      spendId: null,
    });
    // The pre-check reserves the daily budget when it runs, not here.
    expect(calls).toHaveLength(1);
    expect(JSON.parse(sent.body as string)).toEqual({
      action: 'check_submission',
      request_id: 'request',
    });
    expect((sent.headers as Record<string, string>).Authorization).toBe('Bearer token');
  });

  it('gives back a refusal as it is', async () => {
    network(() => new Response('{"message":"limit"}', { status: 429 }));
    const answer = await supabaseDeps(ENV).useQuota(new Request('http://localhost/x'), 'request');
    expect(answer.ok).toBe(false);
    if (!answer.ok) {
      expect(answer.response.status).toBe(429);
      expect(await answer.response.text()).toBe('{"message":"limit"}');
    }
  });
});
