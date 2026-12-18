import { createContext, useContext, useState, type ReactNode } from 'react';

import { usePreferences } from '../diets/PreferencesProvider';
import { forgetPhotos } from '../label/photo-store';
import { useScans } from '../scan/ScansProvider';
import { useAiPermission } from './AiPermissionProvider';
import { startEachOver } from './start-over';

interface StartOverContextValue {
  /**
   * Clears what the phone keeps about the shopper, as on a fresh install, once our server has
   * deleted their data: the diets and settings, the recent scans and lookups, the answer about
   * Claude and the label photos waiting to be read. The first-run screen takes over at once. The
   * downloaded ingredient database stays, and `Api.deleteShopper` has forgotten the session.
   */
  startOver: () => void;
  /** Whether the app has started over since it opened, so the first-run screen says why. */
  startedOver: boolean;
  /** Part of it couldn't be cleared from the phone's storage, and could come back. */
  notCleared: boolean;
}

const StartOverContext = createContext<StartOverContextValue | null>(null);

/** Starts the phone over after "Delete my data". Goes inside the providers it clears. */
export function StartOverProvider({ children }: { children: ReactNode }) {
  const preferences = usePreferences();
  const scans = useScans();
  const ai = useAiPermission();
  const [startedOver, setStartedOver] = useState(false);
  const [notCleared, setNotCleared] = useState(false);

  function startOver() {
    setStartedOver(true);
    setNotCleared(false);
    void startEachOver([
      { name: 'diets and settings', startOver: preferences.startOver },
      { name: 'recent scans', startOver: scans.startOver },
      { name: 'answer about Claude', startOver: ai.startOver },
      { name: 'label photos', startOver: async () => forgetPhotos() },
    ]).then((failed) => {
      if (failed.length > 0) setNotCleared(true);
    });
  }

  return (
    <StartOverContext value={{ startOver, startedOver, notCleared }}>{children}</StartOverContext>
  );
}

export function useStartOver(): StartOverContextValue {
  const value = useContext(StartOverContext);
  if (!value) throw new Error('useStartOver needs a StartOverProvider');
  return value;
}
