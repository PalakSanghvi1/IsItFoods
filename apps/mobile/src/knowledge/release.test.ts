import {
  buildRelease,
  knowledgeBase,
  RELEASE_FORMAT,
  type KnowledgeBase,
  type SourceRule,
} from '@isitfoods/engine';
import { describe, expect, it } from 'vitest';

import {
  bundledRelease,
  fetchUpdate,
  haveVersion,
  knowledgeInUse,
  readDownload,
  type Download,
} from './release';

const BARCODE = '00012345678905';

const rule: SourceRule = {
  id: 'r1',
  scope: 'product',
  scopeId: BARCODE,
  market: 'US',
  ingredient: 'natural_flavors',
  comesFrom: ['plant'],
  verifiedLabels: [{ product: BARCODE, fingerprint: 'abc' }],
  evidence: { kind: 'manufacturer_statement', date: '2026-03-12' },
};

/** The newest published release: the shipped ingredient database and one rule. */
const published = buildRelease(knowledgeBase, [rule]);
const PUBLISHED_AT = '2026-11-23T03:58:19.795458+00:00';

/** As it comes back from the database or the phone's storage: plain JSON. */
function asJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** An `Rpc` that answers every call with `answer`, and records the calls. */
function answering(answer: unknown) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  return {
    calls,
    api: {
      rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
        calls.push({ name, args });
        return Promise.resolve(answer as T);
      },
    },
  };
}

/** The shipped ingredient database with one more descriptor, as an unpublished change would be. */
const changedKb: KnowledgeBase = {
  ...knowledgeBase,
  descriptors: [...knowledgeBase.descriptors, 'test-only descriptor'],
};

describe('the copy the app ships with', () => {
  it('is the bundled ingredient database, with no rules', () => {
    const release = bundledRelease();
    expect(release.knowledgeBase).toBe(knowledgeBase);
    expect(release.rules).toEqual([]);
    expect(release.format).toBe(RELEASE_FORMAT);
    expect(bundledRelease()).toBe(release);
  });

  it('gives its version as what the phone has until a download arrives', () => {
    expect(haveVersion(null)).toBe(bundledRelease().version);
    expect(haveVersion({ release: published, publishedAt: null })).toBe(published.version);
  });
});

describe('readDownload', () => {
  it('reads a saved download back', () => {
    const saved = asJson({ release: published, publishedAt: PUBLISHED_AT });
    const download = readDownload(saved);
    expect(download?.release.version).toBe(published.version);
    expect(download?.release.rules).toEqual([rule]);
    expect(download?.publishedAt).toBe(PUBLISHED_AT);
  });

  it('keeps a download whose publication date is missing', () => {
    expect(readDownload(asJson({ release: published }))?.publishedAt).toBeNull();
  });

  it('refuses anything damaged or in another format, so the app falls back to its own copy', () => {
    const good = asJson(published);
    expect(readDownload(null)).toBeNull();
    expect(readDownload('release')).toBeNull();
    expect(readDownload({ publishedAt: PUBLISHED_AT })).toBeNull();
    expect(readDownload({ release: { ...good, format: RELEASE_FORMAT + 1 } })).toBeNull();
    expect(readDownload({ release: { ...good, version: 'something else' } })).toBeNull();
    expect(readDownload({ release: { ...good, rules: [{ id: 'r1' }] } })).toBeNull();
    expect(readDownload({ release: { ...good, rules: [] } })).toBeNull();
  });
});

describe('fetchUpdate', () => {
  it('asks for a newer release than the one the phone has, in the format it reads', async () => {
    const { api, calls } = answering({ version: published.version, changed: false });
    await fetchUpdate(api, 'abc');
    expect(calls).toEqual([
      { name: 'knowledge_base_update', args: { have: 'abc', supported_format: RELEASE_FORMAT } },
    ]);
  });

  it('says unchanged when the phone has the newest, or nothing is published', async () => {
    const newest = { version: published.version, published_at: PUBLISHED_AT, changed: false };
    expect(await fetchUpdate(answering(newest).api, published.version)).toEqual({
      kind: 'unchanged',
    });
    const none = { version: null, changed: false };
    expect(await fetchUpdate(answering(none).api, 'abc')).toEqual({ kind: 'unchanged' });
  });

  it('returns a newer release once the engine has checked it', async () => {
    const answer = asJson({
      version: published.version,
      published_at: PUBLISHED_AT,
      changed: true,
      release: published,
    });
    const update = await fetchUpdate(answering(answer).api, bundledRelease().version);
    expect(update.kind).toBe('new');
    if (update.kind !== 'new') return;
    expect(update.download.release.version).toBe(published.version);
    expect(update.download.release.rules).toEqual([rule]);
    expect(update.download.publishedAt).toBe(PUBLISHED_AT);
  });

  it('refuses a release the engine rejects, so the app keeps what it has', async () => {
    const tampered = asJson({
      version: published.version,
      changed: true,
      release: { ...published, rules: [{ ...rule, comesFrom: ['unicorns'] }] },
    });
    const update = await fetchUpdate(answering(tampered).api, 'abc');
    expect(update).toMatchObject({ kind: 'unreadable', version: published.version });
  });

  it('refuses a release that isn’t the version the answer names', async () => {
    const other = buildRelease(knowledgeBase, []);
    const answer = asJson({ version: published.version, changed: true, release: other });
    expect(await fetchUpdate(answering(answer).api, 'abc')).toEqual({
      kind: 'unreadable',
      version: published.version,
      problems: [`it holds version ${other.version}`],
    });
  });

  it('refuses an answer that isn’t an object', async () => {
    expect((await fetchUpdate(answering('oops').api, 'abc')).kind).toBe('unreadable');
  });

  it('passes on a failed call, such as no connection, for the caller to try again later', async () => {
    const api = {
      rpc: () => Promise.reject(new Error('fetch failed')),
    };
    await expect(fetchUpdate(api, 'abc')).rejects.toThrow('fetch failed');
  });
});

describe('knowledgeInUse', () => {
  const download: Download = { release: published, publishedAt: PUBLISHED_AT };
  const changedDownload: Download = {
    release: buildRelease(changedKb, [rule]),
    publishedAt: PUBLISHED_AT,
  };

  it('judges with the shipped copy and no rules until a download arrives', () => {
    for (const preferBundledData of [false, true]) {
      expect(knowledgeInUse(null, { preferBundledData })).toEqual({
        kb: knowledgeBase,
        rules: [],
        source: 'bundled',
      });
    }
  });

  it('judges with the download and its rules, the newest release published', () => {
    expect(knowledgeInUse(download, { preferBundledData: false })).toEqual({
      kb: published.knowledgeBase,
      rules: [rule],
      source: 'download',
    });
    // Even when its ingredient database differs from the shipped one.
    expect(knowledgeInUse(changedDownload, { preferBundledData: false })).toEqual({
      kb: changedKb,
      rules: [rule],
      source: 'download',
    });
  });

  it('in development, uses the download when its ingredient database is the shipped one', () => {
    expect(knowledgeInUse(download, { preferBundledData: true }).source).toBe('download');
  });

  it('in development, prefers the data the app was built with, without the download’s rules', () => {
    expect(knowledgeInUse(changedDownload, { preferBundledData: true })).toEqual({
      kb: knowledgeBase,
      rules: [],
      source: 'bundled_data',
    });
  });
});
