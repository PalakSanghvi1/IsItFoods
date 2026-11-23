/**
 * The ingredient database and verified rules the app judges with (build plan step 4.8b): the
 * newest release the phone has downloaded (step 3.7), or else the copy the app ships with, which
 * has no rules. Plain TypeScript with no React Native imports, so the tests run it in Node.
 */
import {
  buildRelease,
  knowledgeBase,
  readRelease,
  RELEASE_FORMAT,
  type KnowledgeBase,
  type KnowledgeBaseRelease,
  type SourceRule,
} from '@isitfoods/engine';

import type { Rpc } from '../scan/lookup';

/** A release downloaded from the backend, as the phone keeps it. */
export interface Download {
  release: KnowledgeBaseRelease;
  /** When it was published, as the backend said, or null if it didn't. */
  publishedAt: string | null;
}

/**
 * What the rules engine judges with:
 * - `bundled`: the copy the app ships with, and no rules, until a download arrives.
 * - `download`: the newest release the phone has downloaded.
 * - `bundled_data`: development only, the copy the app was built with, which differs from the
 *   download (it may hold unpublished changes), and so no rules.
 */
export interface Knowledge {
  kb: KnowledgeBase;
  /** Active verified rules, for `rulesForProduct`. */
  rules: readonly SourceRule[];
  source: 'bundled' | 'download' | 'bundled_data';
}

let bundled: KnowledgeBaseRelease | undefined;

/** The copy the app ships with, as a release with no rules. */
export function bundledRelease(): KnowledgeBaseRelease {
  bundled ??= buildRelease(knowledgeBase, []);
  return bundled;
}

/**
 * Reads a saved download back, checking it again with the engine: the phone's storage can be
 * damaged, and an app update can bring a release format the saved copy isn't in. Null when it
 * can't be used, and the app then judges with the copy it ships with.
 */
export function readDownload(saved: unknown): Download | null {
  if (!isObject(saved)) return null;
  const { release } = readRelease(saved.release);
  if (!release) return null;
  return {
    release,
    publishedAt: typeof saved.publishedAt === 'string' ? saved.publishedAt : null,
  };
}

/**
 * What the backend says about the newest release in the format this app reads:
 * - `unchanged`: it's the one the phone has, or nothing has been published in this format.
 * - `new`: a newer release, which the engine has checked.
 * - `unreadable`: a newer release the engine refused, with why. The app keeps what it has.
 */
export type Update =
  | { kind: 'unchanged' }
  | { kind: 'new'; download: Download }
  | { kind: 'unreadable'; version: string; problems: string[] };

/**
 * Asks `knowledge_base_update` whether there's a newer release than `have` (the version the phone
 * judges with). Throws an `ApiError` when the call fails, such as without a connection.
 */
export async function fetchUpdate(api: Rpc, have: string): Promise<Update> {
  const answer = await api.rpc<unknown>('knowledge_base_update', {
    have,
    supported_format: RELEASE_FORMAT,
  });
  if (!isObject(answer)) {
    return { kind: 'unreadable', version: '', problems: ['the answer is not an object'] };
  }
  if (answer.changed !== true) return { kind: 'unchanged' };
  const version = typeof answer.version === 'string' ? answer.version : '';
  const { release, problems } = readRelease(answer.release);
  if (!release) return { kind: 'unreadable', version, problems };
  if (release.version !== version) {
    return { kind: 'unreadable', version, problems: [`it holds version ${release.version}`] };
  }
  return {
    kind: 'new',
    download: {
      release,
      publishedAt: typeof answer.published_at === 'string' ? answer.published_at : null,
    },
  };
}

/** The version to send as `have`: the download's, or the bundled copy's. */
export function haveVersion(download: Download | null): string {
  return download?.release.version ?? bundledRelease().version;
}

/**
 * What the engine judges with. The download wins whenever there is one, since it's the newest
 * release published. With `preferBundledData` (development builds only), a download whose
 * ingredient database differs from the bundled one gives way to the bundled one, so unpublished
 * changes to `packages/engine/data` can be tried on a phone. Its rules don't come along: they were
 * checked against the published database, and an id can mean something else in the changed one.
 */
export function knowledgeInUse(
  download: Download | null,
  options: { preferBundledData: boolean },
): Knowledge {
  const shipped = bundledRelease();
  if (!download) return { kb: shipped.knowledgeBase, rules: [], source: 'bundled' };
  const { release } = download;
  const fromDownload: Knowledge = {
    kb: release.knowledgeBase,
    rules: release.rules,
    source: 'download',
  };
  if (!options.preferBundledData) return fromDownload;

  // The same rules on the bundled ingredient database give the same version only when the two
  // databases are the same.
  if (buildRelease(shipped.knowledgeBase, release.rules).version === release.version) {
    return fromDownload;
  }
  return { kb: shipped.knowledgeBase, rules: [], source: 'bundled_data' };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
