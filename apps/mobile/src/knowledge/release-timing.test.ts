import { buildRelease, knowledgeBase, readRelease } from '@isitfoods/engine';
import { describe, expect, it } from 'vitest';

import {
  madeUpRules,
  timeRelease,
  TIMING_KEY,
  utf8Bytes,
  type TimingStorage,
} from './release-timing';

/** The phone's storage, in memory, remembering every key it was given. */
function memoryStorage() {
  const items = new Map<string, string>();
  const keys: string[] = [];
  const storage: TimingStorage = {
    setItem: async (key, value) => {
      keys.push(key);
      items.set(key, value);
    },
    getItem: async (key) => items.get(key) ?? null,
    removeItem: async (key) => {
      items.delete(key);
    },
  };
  return { storage, items, keys };
}

describe('madeUpRules', () => {
  it('makes rules the engine reads, each for its own product and list', () => {
    const rules = madeUpRules(300);
    const { release, problems } = readRelease(
      JSON.parse(JSON.stringify(buildRelease(knowledgeBase, rules))),
    );
    expect(problems).toEqual([]);
    expect(release?.rules).toHaveLength(300);
    expect(new Set(rules.map((r) => r.id)).size).toBe(300);
    expect(new Set(rules.map((r) => r.scopeId)).size).toBe(300);
    expect(new Set(rules.map((r) => r.verifiedLabels[0]!.fingerprint)).size).toBe(300);
    expect(rules[0]!.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(rules[0]!.scopeId).toMatch(/^[0-9]{14}$/);
  });

  it('is the same every time, so every phone times the same release', () => {
    expect(madeUpRules(3)).toEqual(madeUpRules(3));
  });

  it('takes about as much room per rule as a published release does (about 335 bytes)', () => {
    const size = (count: number) =>
      JSON.stringify(buildRelease(knowledgeBase, madeUpRules(count))).length;
    const perRule = (size(1000) - size(0)) / 1000;
    expect(perRule).toBeGreaterThan(300);
    expect(perRule).toBeLessThan(380);
  });
});

describe('timeRelease', () => {
  it('times the download and the launch, and leaves nothing behind', async () => {
    const { storage, items, keys } = memoryStorage();
    let clock = 0;
    const timing = await timeRelease(storage, () => (clock += 1), 50);

    expect(timing.rules).toBe(50);
    expect(timing.answerBytes).toBeGreaterThan(50 * 300);
    expect(timing.download.parseMs).toBe(1);
    expect(timing.download.checkMs).toBe(1);
    expect(timing.saveMs).toBe(1);
    expect(timing.launch).toEqual({ readMs: 1, parseMs: 1, checkMs: 1, totalMs: 3 });
    expect(keys).toEqual([TIMING_KEY]);
    expect(items.size).toBe(0);
  });

  it('never touches the real download', async () => {
    const { storage, items } = memoryStorage();
    items.set('knowledge-base-release', 'the real one');
    await timeRelease(storage, () => performance.now(), 10);
    expect([...items]).toEqual([['knowledge-base-release', 'the real one']]);
    expect(TIMING_KEY).not.toBe('knowledge-base-release');
  });

  it('removes its copy even when what it saved can’t be read back', async () => {
    const { storage, items } = memoryStorage();
    const failing: TimingStorage = {
      ...storage,
      setItem: async (key) => {
        items.set(key, '{}');
      },
    };
    await expect(timeRelease(failing, () => 0, 10)).rejects.toThrow('couldn’t be read back');
    expect(items.size).toBe(0);
  });
});

describe('utf8Bytes', () => {
  it('counts text as the API sends it, curly quotes and all', () => {
    for (const text of ['', 'plain', 'it’s', 'crème brûlée', '🧀 cheese']) {
      expect(utf8Bytes(text)).toBe(Buffer.byteLength(text, 'utf8'));
    }
    const release = JSON.stringify(buildRelease(knowledgeBase, madeUpRules(5)));
    expect(utf8Bytes(release)).toBe(Buffer.byteLength(release, 'utf8'));
  });
});
