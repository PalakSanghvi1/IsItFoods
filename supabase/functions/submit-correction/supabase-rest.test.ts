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
  it('reads every active rule, a page at a time, and counts each set of sources once', async () => {
    // 2,500 active rules for lecithin, 1,000 a page as on Supabase. Only the last page says egg.
    const sets = [['plant', 'egg'], ['egg', 'plant'], ['plant']];
    const rules = Array.from({ length: 2500 }, (_, i) => ({
      comes_from: i === 2499 ? ['egg'] : sets[i % 3]!,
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
    expect(sources?.ruleSources.map((r) => [...r].sort().join(','))).toEqual([
      'egg,plant',
      'plant',
      'egg',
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
      return json(url.searchParams.get('offset') === '0' ? [{ comes_from: ['egg'] }] : []);
    });
    const sources = await supabaseDeps(ENV).loadSources('lecithin');
    expect(sources?.ruleSources).toEqual([['egg']]);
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
    await expect(supabaseDeps(ENV).uploadPhoto('a/b.jpg', photo, 'image/jpeg')).resolves.toBe(
      'stored',
    );
    expect(headers['x-upsert']).toBeUndefined();
  });

  it('says when one is already there, in either form Storage uses', async () => {
    network(() => new Response('{"error":"Duplicate"}', { status: 409 }));
    await expect(supabaseDeps(ENV).uploadPhoto('a/b.jpg', photo, 'image/jpeg')).resolves.toBe(
      'exists',
    );
    network(
      () =>
        new Response('{"statusCode":"409","error":"Duplicate","message":"exists"}', {
          status: 400,
        }),
    );
    await expect(supabaseDeps(ENV).uploadPhoto('a/b.jpg', photo, 'image/jpeg')).resolves.toBe(
      'exists',
    );
  });

  it('throws on any other refusal', async () => {
    network(() => new Response('{"statusCode":"413"}', { status: 400 }));
    await expect(supabaseDeps(ENV).uploadPhoto('a/b.jpg', photo, 'image/jpeg')).rejects.toThrow(
      'HTTP 400',
    );
  });
});
