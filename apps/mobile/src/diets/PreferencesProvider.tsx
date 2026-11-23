import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { useKnowledge } from '../knowledge/KnowledgeProvider';
import { preferencesToSave, readPreferences, type Preferences } from './preferences';
import { savePreferences } from './storage';

interface PreferencesContextValue {
  prefs: Preferences;
  /** Changes the preferences with one of the functions in `preferences.ts`, and saves them. */
  update: (change: (prefs: Preferences) => Preferences) => void;
}

interface State {
  /** The choices as saved, the source of truth: they may hold what this database lacks. */
  saved: unknown;
  /** How many changes the shopper has made, so each one is saved. */
  edits: number;
}

const PreferencesContext = createContext<PreferencesContextValue | null>(null);

/**
 * Shares the shopper's diet choices with every screen, and saves each change on the phone. The
 * choices are always read against the ingredient database the engine judges with, so when a newer
 * release arrives, no screen sees settings or overrides it doesn't have (the engine refuses them).
 * What the saved choices hold that this database lacks stays saved, for a release that has it.
 */
export function PreferencesProvider({
  initial,
  children,
}: {
  /** The choices as saved on the phone (`loadSavedPreferences`), or null. */
  initial: unknown;
  children: ReactNode;
}) {
  const { kb } = useKnowledge();
  const [state, setState] = useState<State>({ saved: initial, edits: 0 });
  const prefs = useMemo(() => readPreferences(state.saved, kb), [state.saved, kb]);
  const savedEdits = useRef(0);
  // One write at a time, in order, so a quick run of switches can't save an older state last.
  const queue = useRef(Promise.resolve());

  useEffect(() => {
    if (state.edits === savedEdits.current) return;
    savedEdits.current = state.edits;
    const saved = state.saved as Preferences;
    queue.current = queue.current
      .then(() => savePreferences(saved))
      .catch((error: unknown) => console.warn('Could not save the diet choices', error));
  }, [state]);

  return (
    <PreferencesContext
      value={{
        prefs,
        update: (change) =>
          setState((s) => ({
            saved: preferencesToSave(change(readPreferences(s.saved, kb)), s.saved, kb),
            edits: s.edits + 1,
          })),
      }}
    >
      {children}
    </PreferencesContext>
  );
}

export function usePreferences(): PreferencesContextValue {
  const value = useContext(PreferencesContext);
  if (!value) throw new Error('usePreferences needs a PreferencesProvider');
  return value;
}
