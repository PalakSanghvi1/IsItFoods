/**
 * Work on many products without holding the page up: reading them a page at a time, and the engine's
 * checks with a pause now and then. Plain and tested.
 */

/** The page went on to something else, so the rest isn't wanted. */
export class NotWanted extends Error {}

/** Every page of a list that's answered in barcode order, with where each page ends. */
export async function everyPage<T>(
  load: (after: string | null) => Promise<{ rows: T[]; next: string | null }>,
  { loaded, stopped }: { loaded?: (soFar: number) => void; stopped?: () => boolean } = {},
): Promise<T[]> {
  const all: T[] = [];
  let after: string | null = null;
  for (;;) {
    const { rows, next } = await load(after);
    if (stopped?.()) throw new NotWanted();
    all.push(...rows);
    loaded?.(all.length);
    if (next === null) return all;
    // It never goes back, so a wrong answer can't make it go round for ever.
    if (after !== null && next <= after) throw new Error('The list of products came back wrong.');
    after = next;
  }
}

/** Each one in turn, letting the page answer clicks between them. */
export async function inTurns<T, R>(
  all: readonly T[],
  each: (one: T) => R,
  {
    pause,
    now,
    stopped,
    turn = 30,
  }: {
    pause: () => Promise<void>;
    now: () => number;
    stopped: () => boolean;
    /** How long to work before a pause, in milliseconds. */
    turn?: number;
  },
): Promise<R[]> {
  const done: R[] = [];
  let since = now();
  for (const one of all) {
    if (now() - since > turn) {
      await pause();
      if (stopped()) throw new NotWanted();
      since = now();
    }
    done.push(each(one));
  }
  return done;
}
