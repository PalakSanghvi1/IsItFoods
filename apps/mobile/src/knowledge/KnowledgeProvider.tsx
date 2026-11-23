import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AppState } from 'react-native';

import { api } from '../api/client';
import { fetchUpdate, haveVersion, knowledgeInUse, type Download, type Knowledge } from './release';
import { saveDownload } from './storage';

/** When the app comes back to the front, ask again only if the last answer is older than this. */
const RECHECK_AFTER_MS = 5 * 60_000;
/** While the app stays open, ask this often. */
const CHECK_EVERY_MS = 30 * 60_000;

const KnowledgeContext = createContext<Knowledge | null>(null);

/**
 * Shares the ingredient database and verified rules the engine judges with (build plan step
 * 4.8b), and keeps them current: it asks the backend for a newer release at launch, when the app
 * comes back to the front, and every half hour while it's open. A newer release is saved on the
 * phone, then used at once. Offline, or if the backend can't be reached, what's here stays.
 */
export function KnowledgeProvider({
  initial,
  children,
}: {
  /** The download saved on the phone, read before the splash screen hides. */
  initial: Download | null;
  children: ReactNode;
}) {
  const [download, setDownload] = useState(initial);
  const knowledge = useMemo(
    () => knowledgeInUse(download, { preferBundledData: __DEV__ }),
    [download],
  );
  const have = useRef(haveVersion(initial));
  /** When the backend last answered. */
  const answeredAt = useRef(0);
  const checking = useRef(false);

  useEffect(() => {
    function check(always: boolean) {
      if (checking.current) return;
      if (!always && Date.now() - answeredAt.current < RECHECK_AFTER_MS) return;
      checking.current = true;
      fetchUpdate(api, have.current)
        .then(async (update) => {
          answeredAt.current = Date.now();
          if (update.kind === 'unreadable') {
            console.warn(
              `Ingredient database ${update.version} can't be used: ${update.problems.join('; ')}`,
            );
            return;
          }
          if (update.kind !== 'new') return;
          const { version } = update.download.release;
          // Used at once, and saved so it's there after a restart without a connection. `have`
          // is the saved version: if saving fails, the next check downloads it again and tries
          // once more, so a restart never brings back an older saved release unnoticed.
          setDownload((d) => (d?.release.version === version ? d : update.download));
          try {
            await saveDownload(update.download);
            have.current = version;
          } catch (error) {
            console.warn('Could not save the ingredient database', error);
            answeredAt.current = 0;
          }
        })
        .catch(() => {
          // No connection or a server error: keep what's here, and ask again next time.
        })
        .finally(() => {
          checking.current = false;
        });
    }

    check(true);
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') check(false);
    });
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') check(false);
    }, CHECK_EVERY_MS);
    return () => {
      subscription.remove();
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (knowledge.source === 'bundled_data') {
      console.warn(
        'Judging with the ingredient database this build was made with, which differs from the ' +
          'published one, and without verified rules. Publish it (npm run kb:publish) to use rules.',
      );
    }
  }, [knowledge.source]);

  return <KnowledgeContext value={knowledge}>{children}</KnowledgeContext>;
}

/** The ingredient database and verified rules to judge with. */
export function useKnowledge(): Knowledge {
  const value = useContext(KnowledgeContext);
  if (!value) throw new Error('useKnowledge needs a KnowledgeProvider');
  return value;
}
