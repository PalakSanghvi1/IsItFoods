import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

import type { Preferences } from './preferences';
import { savePreferences } from './storage';

interface PreferencesContextValue {
  prefs: Preferences;
  /** Changes the preferences with one of the functions in `preferences.ts`, and saves them. */
  update: (change: (prefs: Preferences) => Preferences) => void;
}

const PreferencesContext = createContext<PreferencesContextValue | null>(null);

/** Shares the shopper's diet choices with every screen, and saves each change on the phone. */
export function PreferencesProvider({
  initial,
  children,
}: {
  initial: Preferences;
  children: ReactNode;
}) {
  const [prefs, setPrefs] = useState(initial);
  const saved = useRef(initial);
  // One write at a time, in order, so a quick run of switches can't save an older state last.
  const queue = useRef(Promise.resolve());

  useEffect(() => {
    if (prefs === saved.current) return;
    saved.current = prefs;
    queue.current = queue.current
      .then(() => savePreferences(prefs))
      .catch((error: unknown) => console.warn('Could not save the diet choices', error));
  }, [prefs]);

  return (
    <PreferencesContext value={{ prefs, update: (change) => setPrefs(change) }}>
      {children}
    </PreferencesContext>
  );
}

export function usePreferences(): PreferencesContextValue {
  const value = useContext(PreferencesContext);
  if (!value) throw new Error('usePreferences needs a PreferencesProvider');
  return value;
}
