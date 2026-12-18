import { Image } from 'expo-image';
import { createContext, useContext, useState, type ReactNode } from 'react';

import { api } from '../api/client';
import { usePreferences } from '../diets/PreferencesProvider';
import { forgetPhotos } from '../label/photo-store';
import { useScans } from '../scan/ScansProvider';
import { useAiPermission } from './AiPermissionProvider';
import { startEachOver, StartOvers } from './start-over';

/** Why the app started over: our server deleted the data, or the shopper cleared only the phone. */
export type StartedOver = 'deleted' | 'phone';

interface StartOverContextValue {
  /**
   * Clears what the phone keeps about the shopper, as on a fresh install: the diets and settings,
   * the recent scans and lookups, the answer about Claude, label photos waiting to be read, the
   * package photos expo-image has kept, and a deleted shopper's sign-in the phone couldn't remove.
   * The first-run screen takes over at once. The downloaded ingredient database stays.
   */
  startOver: (why: StartedOver) => void;
  /** Why the app has started over since it opened, if it has, so the first-run screen says so. */
  startedOver: StartedOver | null;
  /** Part of it couldn't be cleared from the phone's storage, and could come back. */
  notCleared: boolean;
  /**
   * A check that stays true until the app next starts over, for work that opens a screen once it's
   * done, so a late answer doesn't open one over the first-run screen.
   */
  watch: () => () => boolean;
}

const StartOverContext = createContext<StartOverContextValue | null>(null);

/**
 * Open Food Facts package photos expo-image has kept, which show what the shopper looked at, and
 * label photos it has shown.
 */
async function clearImageCache(): Promise<void> {
  const [disk, memory] = await Promise.all([Image.clearDiskCache(), Image.clearMemoryCache()]);
  if (!disk || !memory) throw new Error('expo-image didn’t clear its cache');
}

/** Starts the phone over after "Delete my data". Goes inside the providers it clears. */
export function StartOverProvider({ children }: { children: ReactNode }) {
  const preferences = usePreferences();
  const scans = useScans();
  const ai = useAiPermission();
  const [startedOver, setStartedOver] = useState<StartedOver | null>(null);
  const [notCleared, setNotCleared] = useState(false);
  const [startOvers] = useState(() => new StartOvers());

  function startOver(why: StartedOver) {
    startOvers.add();
    setStartedOver(why);
    setNotCleared(false);
    void startEachOver([
      { name: 'diets and settings', startOver: preferences.startOver },
      { name: 'recent scans', startOver: scans.startOver },
      { name: 'answer about Claude', startOver: ai.startOver },
      { name: 'label photos', startOver: async () => forgetPhotos() },
      { name: 'package photos', startOver: clearImageCache },
      { name: 'old sign-in', startOver: () => api.clearForgottenSession() },
    ]).then((failed) => {
      if (failed.length > 0) setNotCleared(true);
    });
  }

  return (
    <StartOverContext
      value={{ startOver, startedOver, notCleared, watch: () => startOvers.watch() }}
    >
      {children}
    </StartOverContext>
  );
}

export function useStartOver(): StartOverContextValue {
  const value = useContext(StartOverContext);
  if (!value) throw new Error('useStartOver needs a StartOverProvider');
  return value;
}
