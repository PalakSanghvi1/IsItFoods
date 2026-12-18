/** Keeps the shopper's diet choices on the phone, until accounts arrive and they can sync. */
import AsyncStorage from '@react-native-async-storage/async-storage';

import type { Preferences } from './preferences';

const KEY = 'preferences';

/**
 * The saved choices as they were saved, or null when there are none or they can't be read. They
 * stay the source of truth: `readPreferences` reads them against whichever ingredient database is
 * in use, which a new release can change.
 */
export async function loadSavedPreferences(): Promise<unknown> {
  try {
    const saved = await AsyncStorage.getItem(KEY);
    return saved === null ? null : (JSON.parse(saved) as unknown);
  } catch (error) {
    console.warn('Could not read the saved diet choices', error);
    return null;
  }
}

export async function savePreferences(prefs: Preferences): Promise<void> {
  await AsyncStorage.setItem(KEY, JSON.stringify(prefs));
}

/** Forgets the saved choices, when the app starts over after "Delete my data". */
export async function removePreferences(): Promise<void> {
  await AsyncStorage.removeItem(KEY);
}
