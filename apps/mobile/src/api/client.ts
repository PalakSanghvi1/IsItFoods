/** The app's one connection to the Supabase project, with its session kept on the phone. */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { Api, type Session } from './supabase';

const SESSION_KEY = 'session';

export const api = new Api({
  // Inlined when the app is bundled, from apps/mobile/.env (git-ignored). Both are public.
  url: process.env.EXPO_PUBLIC_SUPABASE_URL ?? '',
  key: process.env.EXPO_PUBLIC_SUPABASE_KEY ?? '',
  fetch: (input, init) => fetch(input, init),
  store: {
    async load() {
      try {
        const saved = await AsyncStorage.getItem(SESSION_KEY);
        const session = saved === null ? null : (JSON.parse(saved) as Partial<Session>);
        return typeof session?.accessToken === 'string' &&
          typeof session.refreshToken === 'string' &&
          typeof session.expiresAt === 'number'
          ? (session as Session)
          : null;
      } catch {
        return null;
      }
    },
    async save(session) {
      await AsyncStorage.setItem(SESSION_KEY, JSON.stringify(session));
    },
    async clear() {
      await AsyncStorage.removeItem(SESSION_KEY);
    },
  },
});
