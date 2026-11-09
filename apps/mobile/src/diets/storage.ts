/** Keeps the shopper's diet choices on the phone, until accounts arrive and they can sync. */
import type { KnowledgeBase } from '@isitfoods/engine';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { defaultPreferences, readPreferences, type Preferences } from './preferences';

const KEY = 'preferences';

/** The saved choices, or a new install's when nothing usable is saved. */
export async function loadPreferences(kb: KnowledgeBase): Promise<Preferences> {
  try {
    const saved = await AsyncStorage.getItem(KEY);
    return readPreferences(saved === null ? null : JSON.parse(saved), kb);
  } catch (error) {
    console.warn('Could not read the saved diet choices', error);
    return defaultPreferences(kb);
  }
}

export async function savePreferences(prefs: Preferences): Promise<void> {
  await AsyncStorage.setItem(KEY, JSON.stringify(prefs));
}
