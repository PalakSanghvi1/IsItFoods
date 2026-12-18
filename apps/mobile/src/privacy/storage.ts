/** Keeps the shopper's answer about Claude on the phone. It's never sent to our server. */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { readAnswer, type AiAnswer } from './ai-permission';

const KEY = 'aiAnswer';

/** The saved answer, or null when there's none, it can't be read, or the notice has changed. */
export async function loadAiAnswer(): Promise<AiAnswer | null> {
  try {
    const saved = await AsyncStorage.getItem(KEY);
    return saved === null ? null : readAnswer(JSON.parse(saved));
  } catch (error) {
    console.warn('Could not read the answer about Claude', error);
    return null;
  }
}

/**
 * Saves the answer. If a no can't be written, this tries to remove what's there instead, so an
 * earlier yes isn't left behind: without an answer, the app asks.
 */
export async function saveAiAnswer(answer: AiAnswer): Promise<void> {
  try {
    await AsyncStorage.setItem(KEY, JSON.stringify(answer));
  } catch (error) {
    if (!answer.allowed) await AsyncStorage.removeItem(KEY).catch(() => {});
    throw error;
  }
}

/** Forgets the answer, when the app starts over after "Delete my data", so it asks again. */
export async function removeAiAnswer(): Promise<void> {
  await AsyncStorage.removeItem(KEY);
}
