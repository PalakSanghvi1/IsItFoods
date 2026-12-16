/** Keeps the newest downloaded ingredient database and rules on the phone, for offline verdicts. */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { readDownload, type Download } from './release';

const KEY = 'knowledge-base-release';

/** How long the last loadDownload took, and how many rules it read: for the release timing. */
let lastLoad: { ms: number; rules: number } | null = null;

/** The saved download, or null when there's none or it can't be used. Never throws. */
export async function loadDownload(): Promise<Download | null> {
  const started = performance.now();
  try {
    const saved = await AsyncStorage.getItem(KEY);
    const download = saved === null ? null : readDownload(JSON.parse(saved));
    lastLoad = { ms: performance.now() - started, rules: download?.release.rules.length ?? 0 };
    return download;
  } catch (error) {
    console.warn('Could not read the saved ingredient database', error);
    return null;
  }
}

/**
 * How long this launch took to read the saved release (reading, parsing and checking it, alongside
 * the rest of the launch), and how many rules it had. Null if it hasn't been read.
 */
export function lastLoadTiming(): { ms: number; rules: number } | null {
  return lastLoad;
}

export async function saveDownload(download: Download): Promise<void> {
  await AsyncStorage.setItem(KEY, JSON.stringify(download));
}
