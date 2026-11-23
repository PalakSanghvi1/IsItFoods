import type { KnowledgeBase } from '@isitfoods/engine';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

import { useKnowledge } from '../knowledge/KnowledgeProvider';
import { readPreferences, type Preferences } from './preferences';
import { savePreferences } from './storage';

interface PreferencesContextValue {
  prefs: Preferences;
  /** Changes the preferences with one of the functions in `preferences.ts`, and saves them. */
  update: (change: (prefs: Preferences) => Preferences) => void;
}

interface State {
  prefs: Preferences;
  /** The ingredient database the preferences were read against. */
  kb: KnowledgeBase;
  /** How many changes the shopper has made, so each one is saved. */
  edits: number;
}

const PreferencesContext = createContext<PreferencesContextValue | null>(null);

/**
 * Shares the shopper's diet choices with every screen, and saves each change on the phone. When a
 * newer ingredient database arrives, the choices are read again against it before any screen
 * draws, because the rules engine refuses settings and overrides the database doesn't have. That
 * reading isn't saved by itself, as at launch: only the shopper's own changes are.
 */
export function PreferencesProvider({
  initial,
  children,
}: {
  initial: Preferences;
  children: ReactNode;
}) {
  const { kb } = useKnowledge();
  const [state, setState] = useState<State>({ prefs: initial, kb, edits: 0 });
  const savedEdits = useRef(0);
  // One write at a time, in order, so a quick run of switches can't save an older state last.
  const queue = useRef(Promise.resolve());

  let current = state;
  if (state.kb !== kb) {
    // React's way to adjust state when what it depends on changes: it draws again at once,
    // before any screen sees preferences read against the old database.
    current = { prefs: readPreferences(state.prefs, kb), kb, edits: state.edits };
    setState(current);
  }

  useEffect(() => {
    if (state.edits === savedEdits.current) return;
    savedEdits.current = state.edits;
    const { prefs } = state;
    queue.current = queue.current
      .then(() => savePreferences(prefs))
      .catch((error: unknown) => console.warn('Could not save the diet choices', error));
  }, [state]);

  return (
    <PreferencesContext
      value={{
        prefs: current.prefs,
        update: (change) =>
          setState((s) => ({ prefs: change(s.prefs), kb: s.kb, edits: s.edits + 1 })),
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
