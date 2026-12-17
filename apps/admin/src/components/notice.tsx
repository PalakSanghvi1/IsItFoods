import { useState } from 'react';
import { ApiError } from '../api/client.ts';

/**
 * Runs a change to a brand rule or one of its products. When it's refused, what's on screen isn't
 * how things are: they're loaded again, so the same thing isn't refused each time.
 */
export type Attempt = (
  work: () => Promise<void>,
  /** What else to load again then, besides the page's data. */
  again?: () => void,
) => Promise<void>;

/** `gone`: what it was about leaves the page, so what came of it is brought into view. */
export type Say = (text: string, options?: { done?: boolean; gone?: boolean }) => void;

/** What came of the last thing done, said at the top of the page. */
export function useNotice(reload: () => Promise<void>) {
  const [notice, setNotice] = useState<{ text: string; done: boolean } | null>(null);
  const say: Say = (text, { done = true, gone = false } = {}) => {
    setNotice({ text, done });
    if (gone || !done) window.scrollTo({ top: 0 });
  };
  // Said up here, since what it was about can be gone from its card once that's loaded again.
  const attempt: Attempt = async (work, again) => {
    try {
      await work();
    } catch (e) {
      if (e instanceof ApiError && (e.changed || e.gone || e.refused)) {
        say(e.message, { done: false });
        await reload();
        again?.();
      }
      throw e;
    }
  };
  return { notice, say, attempt, clear: () => setNotice(null) };
}

export function Notice({ notice }: { notice: { text: string; done: boolean } | null }) {
  if (notice === null) return null;
  return (
    <p role="status" className={notice.done ? 'banner banner-ok' : 'banner'}>
      {notice.text}
    </p>
  );
}
