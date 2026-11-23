/** Keeps the newest downloaded ingredient database and rules on the phone, for offline verdicts. */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { readDownload, type Download } from './release';

const KEY = 'knowledge-base-release';

/** The saved download, or null when there's none or it can't be used. Never throws. */
export async function loadDownload(): Promise<Download | null> {
  try {
    const saved = await AsyncStorage.getItem(KEY);
    return saved === null ? null : readDownload(JSON.parse(saved));
  } catch (error) {
    console.warn('Could not read the saved ingredient database', error);
    return null;
  }
}

export async function saveDownload(download: Download): Promise<void> {
  await AsyncStorage.setItem(KEY, JSON.stringify(download));
}
