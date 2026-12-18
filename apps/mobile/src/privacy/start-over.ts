/**
 * Starting over on the phone, once "Delete my data" has deleted what our server had (build 8): the
 * diets and settings, the recent scans and the answer about Claude go too, and the app opens on the
 * first-run screen, as after a fresh install. The downloaded ingredient database stays: nothing in
 * it is about the shopper, and keeping it saves a download.
 *
 * Plain TypeScript with no React Native imports, so the tests run it in Node. `StartOverProvider`
 * puts it together with the providers that hold each part.
 */

/**
 * Every key the app saves under on the phone (AsyncStorage), and what starting over does with it.
 * start-over.test.ts fails for a key that isn't here, so each new one is decided. docs/privacy.md
 * and docs/privacy-policy.md say the same.
 */
export const SAVED_ON_PHONE = {
  /** The diets, their settings and the shopper's overrides (src/diets/storage.ts). */
  preferences: 'cleared',
  /** The last 20 products looked up (src/scan/storage.ts). */
  recentScans: 'cleared',
  /** The answer about Claude (src/privacy/storage.ts), so the app asks again. */
  aiAnswer: 'cleared',
  /**
   * The sign-in (src/api/client.ts): `Api.deleteShopper` forgets the deleted shopper's before it
   * says it's done, and starting over tries again if the phone couldn't. A newer one, with nothing
   * under it, stays.
   */
  session: 'cleared',
  /** The downloaded ingredient database and rules, which are the same for everyone. */
  'knowledge-base-release': 'kept',
  /** Development builds only: the release timing's made-up release, removed after each run. */
  'release-timing-test': 'kept',
} as const satisfies Record<string, 'cleared' | 'kept'>;

/** What a write reports once it's done, unless the app has started over since it was queued. */
export interface AfterSaving {
  saved?: () => void;
  failed?: (error: unknown) => void;
}

/**
 * Writes one thing kept on the phone, one write at a time and in order, so a quick run of changes
 * can't save an older one last. Starting over (`clear`) removes it after every write already
 * queued, so none of them can bring it back, and drops what those writes report.
 */
export class SaveQueue {
  #tail: Promise<void> = Promise.resolve();
  #round = 0;

  /** Goes up each time the app starts over. Work begun in an earlier round keeps nothing. */
  get round(): number {
    return this.#round;
  }

  /** Queues a write after those before it. */
  save(write: () => Promise<void>, after: AfterSaving = {}): void {
    const round = this.#round;
    this.#tail = this.#tail
      .then(write)
      .then(
        () => {
          if (round === this.#round) after.saved?.();
        },
        (error: unknown) => {
          if (round === this.#round) after.failed?.(error);
        },
      )
      // One that throws mustn't hold up the writes after it.
      .catch((error: unknown) => console.warn('A save’s follow-up failed', error));
  }

  /**
   * Starts over: queues `remove` after every write already queued, and drops what those writes
   * report. A write queued later runs after it. Rejects if `remove` fails.
   */
  clear(remove: () => Promise<void>): Promise<void> {
    this.#round += 1;
    const removed = this.#tail.then(remove);
    this.#tail = removed.catch(() => undefined);
    return removed;
  }
}

/**
 * Counts how often the app has started over, so work begun before (a lookup that would open a
 * result, say) can tell, and not open a screen over the first-run screen.
 */
export class StartOvers {
  #count = 0;

  /** The app has started over. */
  add(): void {
    this.#count += 1;
  }

  /** A check that stays true until the app next starts over. */
  watch(): () => boolean {
    const at = this.#count;
    return () => this.#count === at;
  }
}

/** One part of what the app keeps about the shopper, as the provider that holds it starts over. */
export interface KeptPart {
  /** What it is, for the log. */
  name: string;
  /**
   * Forgets it in memory at once, then resolves once it's removed from the phone's storage, after
   * any write already on its way. Rejects if it couldn't be removed.
   */
  startOver: () => Promise<void>;
}

/**
 * Starts the phone over. Every part forgets what it holds in memory before anything is awaited, so
 * the app shows the first-run screen even if the phone's storage fails, and one part failing
 * doesn't stop the others. Never throws: resolves with the names of the parts that couldn't be
 * removed from storage. Those come back the next time the app opens, until the shopper's next
 * choice saves over them.
 */
export async function startEachOver(parts: readonly KeptPart[]): Promise<string[]> {
  // An async function runs up to its first await at once, so each part forgets straight away, and
  // one that throws becomes a rejection here rather than stopping the loop.
  const removals = parts.map(async (part) => part.startOver());
  const results = await Promise.allSettled(removals);
  const failed: string[] = [];
  results.forEach((result, i) => {
    if (result.status === 'fulfilled') return;
    const { name } = parts[i]!;
    console.warn(`Could not clear the ${name} from the phone`, result.reason);
    failed.push(name);
  });
  return failed;
}
