/**
 * Times how this phone reads a release with thousands of product rules (build plan step 5.6c), as
 * brand rules will make them: one rule per product, each with its own list's fingerprint. It builds a
 * made-up release on the ingredient database the app ships with, then times what the app does with a
 * real one:
 * - when one is downloaded (`fetchUpdate`): parsing the answer, and the engine's check (`readRelease`)
 * - when the app starts (`loadDownload`, before the splash screen hides): reading the saved copy,
 *   parsing it, and the same check
 *
 * Development builds only: My diets shows a button for it in Expo Go. Plain TypeScript with no React
 * Native imports, so the tests run it in Node with the storage passed in.
 */
import {
  buildRelease,
  contentHash,
  knowledgeBase,
  LABEL_FINGERPRINT_VERSION,
  readRelease,
  type SourceRule,
} from '@isitfoods/engine';

import { readDownload, type Download } from './release';

/** As many products as the plan's brand rules will cover (docs/architecture.md). */
export const TIMING_RULES = 5_000;

/** Where the timing keeps its copy while it runs: never where the real download is saved. */
export const TIMING_KEY = 'release-timing-test';

export interface TimingStorage {
  setItem(key: string, value: string): Promise<void>;
  getItem(key: string): Promise<string | null>;
  removeItem(key: string): Promise<void>;
}

export interface ReleaseTiming {
  rules: number;
  /** The answer a phone with no release downloads, in bytes as UTF-8, before any compression. */
  answerBytes: number;
  /** Parsing that answer, and the engine checking the release in it. */
  download: { parseMs: number; checkMs: number };
  /** Saving it on the phone. */
  saveMs: number;
  /** At launch: reading the saved copy, parsing it and checking it, and all three together. */
  launch: { readMs: number; parseMs: number; checkMs: number; totalMs: number };
}

/**
 * Made-up product rules shaped like a brand rule's members: each for its own product, checked
 * against its own list. Ids and fingerprints are hashes, which compress as badly as the real ones.
 */
export function madeUpRules(count: number): SourceRule[] {
  return Array.from({ length: count }, (_, i) => {
    const barcode = `0099930${String(i).padStart(7, '0')}`;
    const hex = contentHash(`rule ${i}`) + contentHash(`id ${i}`);
    return {
      id: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20)}`,
      scope: 'product',
      scopeId: barcode,
      market: 'US',
      ingredient: 'enzymes',
      within: 'cheese',
      comesFrom: ['fermentation_additive'],
      verifiedLabels: [
        {
          product: barcode,
          fingerprint: `${LABEL_FINGERPRINT_VERSION}:${contentHash(`made-up list ${i}`)}`,
        },
      ],
      evidence: { kind: 'manufacturer_statement', date: '2026-12-01' },
    };
  });
}

/**
 * Builds a release with `count` made-up rules and times reading it as the app does. It saves under
 * TIMING_KEY and removes that before it returns, whatever happens. Throws if the engine refuses the
 * release, which would be a bug here.
 */
export async function timeRelease(
  storage: TimingStorage,
  now: () => number,
  count = TIMING_RULES,
): Promise<ReleaseTiming> {
  const release = buildRelease(knowledgeBase, madeUpRules(count));
  // As knowledge_base_update answers a phone that has none, and as the phone saves it.
  const answer = JSON.stringify({
    version: release.version,
    published_at: '2026-12-15T00:00:00+00:00',
    changed: true,
    release,
  });
  const saved: Download = { release, publishedAt: '2026-12-15T00:00:00+00:00' };

  const downloadStart = now();
  const parsed = JSON.parse(answer) as { release: unknown };
  const downloadParsed = now();
  const read = readRelease(parsed.release);
  const downloadChecked = now();
  if (!read.release)
    throw new Error(`The made-up release was refused: ${read.problems.join('; ')}`);

  try {
    const saveStart = now();
    await storage.setItem(TIMING_KEY, JSON.stringify(saved));
    const saveMs = now() - saveStart;

    const launchStart = now();
    const text = await storage.getItem(TIMING_KEY);
    const launchRead = now();
    const savedAgain = JSON.parse(text ?? 'null') as unknown;
    const launchParsed = now();
    const download = readDownload(savedAgain);
    const launchChecked = now();
    if (download?.release.version !== release.version) {
      throw new Error('The saved copy couldn’t be read back.');
    }

    return {
      rules: count,
      answerBytes: utf8Bytes(answer),
      download: {
        parseMs: downloadParsed - downloadStart,
        checkMs: downloadChecked - downloadParsed,
      },
      saveMs,
      launch: {
        readMs: launchRead - launchStart,
        parseMs: launchParsed - launchRead,
        checkMs: launchChecked - launchParsed,
        totalMs: launchChecked - launchStart,
      },
    };
  } finally {
    await storage.removeItem(TIMING_KEY);
  }
}

/** How many bytes text takes as UTF-8, as the API sends it. */
export function utf8Bytes(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      // A pair of surrogates: one character of 4 bytes.
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}
