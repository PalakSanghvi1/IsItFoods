import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SAVED_ON_PHONE, SaveQueue, startEachOver, StartOvers, type KeptPart } from './start-over';

/** A promise to settle by hand, for writes that are still on their way. */
function later() {
  let settle!: { resolve: () => void; reject: (error: Error) => void };
  const promise = new Promise<void>((resolve, reject) => {
    settle = { resolve, reject };
  });
  return { promise, ...settle };
}

/** The phone's storage for one key, as a provider writes it through its queue. */
function phone() {
  const stored: { value: string | null } = { value: null };
  const queue = new SaveQueue();
  return {
    stored,
    queue,
    save: (value: string, after?: Parameters<SaveQueue['save']>[1]) =>
      queue.save(async () => {
        stored.value = value;
      }, after),
    clear: () =>
      queue.clear(async () => {
        stored.value = null;
      }),
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('what the phone keeps', () => {
  it('has a decision for every key the app saves under', () => {
    const src = new URL('..', import.meta.url);
    const keys = new Set<string>();
    for (const file of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
      if (!/\.tsx?$/.test(file) || /\.test\.ts$/.test(file)) continue;
      const text = readFileSync(new URL(file.replaceAll('\\', '/'), src), 'utf8');
      if (!/AsyncStorage|removeItem/.test(text)) continue;
      for (const [, key] of text.matchAll(/const \w*KEY = '([^']+)'/g)) keys.add(key!);
    }
    expect([...keys].sort()).toEqual(Object.keys(SAVED_ON_PHONE).sort());
  });

  it('clears what’s about the shopper, and keeps the ingredient database', () => {
    const cleared = Object.entries(SAVED_ON_PHONE)
      .filter(([, what]) => what === 'cleared')
      .map(([key]) => key);
    expect(cleared.sort()).toEqual(['aiAnswer', 'preferences', 'recentScans', 'session']);
    expect(SAVED_ON_PHONE['knowledge-base-release']).toBe('kept');
  });
});

describe('saving in order', () => {
  it('writes one at a time, so the newest is saved last', async () => {
    const { stored, queue } = phone();
    const first = later();
    queue.save(async () => {
      await first.promise;
      stored.value = 'old';
    });
    queue.save(async () => {
      stored.value = 'new';
    });
    first.resolve();
    await flush();
    expect(stored.value).toBe('new');
  });

  it('carries on after a write fails, and says so', async () => {
    const { stored, queue, save } = phone();
    const failed = vi.fn();
    queue.save(() => Promise.reject(new Error('disk full')), { failed });
    save('next');
    await flush();
    expect(failed).toHaveBeenCalledWith(new Error('disk full'));
    expect(stored.value).toBe('next');
  });
});

describe('clearing it', () => {
  it('removes it after a write already on its way, so the old value can’t come back', async () => {
    const { stored, queue, clear } = phone();
    const slow = later();
    queue.save(async () => {
      await slow.promise;
      stored.value = 'old diets';
    });
    const cleared = clear();
    slow.resolve();
    await cleared;
    expect(stored.value).toBeNull();
  });

  it('keeps a choice made after it', async () => {
    const { stored, save, clear } = phone();
    save('old diets');
    void clear();
    save('new diets');
    await flush();
    expect(stored.value).toBe('new diets');
  });

  it('drops what earlier writes report, but not later ones', async () => {
    const { queue, save, clear } = phone();
    const slow = later();
    const before = { saved: vi.fn(), failed: vi.fn() };
    queue.save(() => slow.promise, before);
    queue.save(() => Promise.reject(new Error('disk full')), before);
    void clear();
    const after = { saved: vi.fn(), failed: vi.fn() };
    save('new', after);
    slow.resolve();
    await flush();
    expect(before.saved).not.toHaveBeenCalled();
    expect(before.failed).not.toHaveBeenCalled();
    expect(after.saved).toHaveBeenCalledTimes(1);
  });

  it('counts each start over, for lookups still on their way', () => {
    const { queue, clear } = phone();
    const round = queue.round;
    void clear();
    expect(queue.round).not.toBe(round);
  });

  it('says when it couldn’t remove it, and still saves what comes after', async () => {
    const { stored, queue, save } = phone();
    await expect(queue.clear(() => Promise.reject(new Error('disk full')))).rejects.toThrow(
      'disk full',
    );
    save('new diets');
    await flush();
    expect(stored.value).toBe('new diets');
  });
});

describe('starting over', () => {
  let warned: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('forgets every part in memory at once, before any storage answers', () => {
    const forgotten: string[] = [];
    const part = (name: string): KeptPart => ({
      name,
      startOver: () => {
        forgotten.push(name);
        return new Promise(() => {});
      },
    });
    void startEachOver([part('diets'), part('recent scans'), part('answer about Claude')]);
    expect(forgotten).toEqual(['diets', 'recent scans', 'answer about Claude']);
  });

  it('clears the others when one fails, and names it', async () => {
    const done: string[] = [];
    const failed = await startEachOver([
      { name: 'diets', startOver: () => Promise.reject(new Error('disk full')) },
      {
        name: 'recent scans',
        startOver: () => {
          throw new Error('a bug');
        },
      },
      { name: 'answer about Claude', startOver: async () => void done.push('answer about Claude') },
    ]);
    expect(failed).toEqual(['diets', 'recent scans']);
    expect(done).toEqual(['answer about Claude']);
    expect(warned).toHaveBeenCalledTimes(2);
  });

  it('names nothing when everything is cleared', async () => {
    expect(await startEachOver([{ name: 'diets', startOver: async () => {} }])).toEqual([]);
    expect(warned).not.toHaveBeenCalled();
  });
});

describe('work begun before a start over', () => {
  it('can tell, and stop before it opens a screen', () => {
    const startOvers = new StartOvers();
    const before = startOvers.watch();
    expect(before()).toBe(true);
    startOvers.add();
    expect(before()).toBe(false);
    // Work begun after it carries on.
    expect(startOvers.watch()()).toBe(true);
  });
});
