import { createContext, useContext, useState, type ReactNode } from 'react';

import {
  answerNow,
  choiceFrom,
  permissionFrom,
  type AiAnswer,
  type AiChoice,
  type AiPermission,
} from './ai-permission';
import { SaveQueue } from './start-over';
import { removeAiAnswer, saveAiAnswer } from './storage';

interface AiPermissionContextValue {
  choice: AiChoice;
  /** What `readLabel` and `submitCorrection` need, or null until the shopper says yes. */
  permission: AiPermission | null;
  /**
   * Records the shopper's yes or no, which counts at once, and saves it on the phone. Returns the
   * permission, so a yes can be followed straight away by the sending it was asked for.
   */
  answer: (allowed: boolean) => AiPermission | null;
  /** The newest answer counts, but couldn't be saved, so the app may not remember it. */
  notSaved: boolean;
  /**
   * Forgets the answer, as on a fresh install, so the app asks again: in memory at once, then on
   * the phone after any save already on its way. For "Delete my data" (`useStartOver`).
   */
  startOver: () => Promise<void>;
}

const AiPermissionContext = createContext<AiPermissionContextValue | null>(null);

/** Shares the shopper's answer about Claude reading what they send with every screen. */
export function AiPermissionProvider({
  initial,
  children,
}: {
  /** The answer saved on the phone (`loadAiAnswer`), or null. */
  initial: AiAnswer | null;
  children: ReactNode;
}) {
  const [current, setCurrent] = useState(initial);
  const [notSaved, setNotSaved] = useState(false);
  // One write at a time, in order, so a quick yes and no can't save the yes last.
  const [queue] = useState(() => new SaveQueue());

  function answer(allowed: boolean): AiPermission | null {
    const next = answerNow(allowed, new Date());
    setCurrent(next);
    queue.save(() => saveAiAnswer(next), {
      saved: () => setNotSaved(false),
      failed: (error) => {
        console.warn('Could not save the answer about Claude', error);
        setNotSaved(true);
      },
    });
    return permissionFrom(next);
  }

  function startOver(): Promise<void> {
    setCurrent(null);
    setNotSaved(false);
    return queue.clear(removeAiAnswer);
  }

  return (
    <AiPermissionContext
      value={{
        choice: choiceFrom(current),
        permission: permissionFrom(current),
        answer,
        notSaved,
        startOver,
      }}
    >
      {children}
    </AiPermissionContext>
  );
}

export function useAiPermission(): AiPermissionContextValue {
  const value = useContext(AiPermissionContext);
  if (!value) throw new Error('useAiPermission needs an AiPermissionProvider');
  return value;
}
