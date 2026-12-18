/** Keeps the recent scans on the phone. */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { readRecentScans, type RecentScan } from './recent';

const KEY = 'recentScans';

export async function loadRecentScans(): Promise<RecentScan[]> {
  try {
    const saved = await AsyncStorage.getItem(KEY);
    return saved === null ? [] : readRecentScans(JSON.parse(saved));
  } catch (error) {
    console.warn('Could not read the recent scans', error);
    return [];
  }
}

export async function saveRecentScans(scans: RecentScan[]): Promise<void> {
  await AsyncStorage.setItem(KEY, JSON.stringify(scans));
}

/** Forgets the recent scans, when the app starts over after "Delete my data". */
export async function removeRecentScans(): Promise<void> {
  await AsyncStorage.removeItem(KEY);
}
