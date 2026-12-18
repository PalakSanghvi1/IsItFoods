/**
 * "Delete my data" on the Privacy screen (build plan step 7.2): what it says before, during and after.
 * Apple counts the automatic sign-in as a guest account, which people must be able to delete in the
 * app (App Review Guideline 5.1.1(v)). `Api.deleteShopper` does the deleting, and once the server
 * has said it's done, the phone starts over too (start-over.ts).
 *
 * docs/privacy-policy.md ("Deleting your data") says the same, so change them together. Plain
 * TypeScript with no React Native imports, so the tests run it in Node.
 */
import { ApiError } from '../api/supabase';
import { CONFIG_MESSAGE } from '../scan/messages';

/** Shown before anything is deleted: what goes and what stays. */
export const DELETE_QUESTION = {
  title: 'Delete what we have from you?',
  goes: {
    heading: 'This goes, for good',
    items: [
      'This phone’s ID on our server.',
      'Every photo you’ve sent us, and our record of each label we read for you.',
      'Your suggestions, with their notes, links and photos.',
      'On this phone: your diets, settings, overrides and recent scans, your answer about Claude, and its copies of package photos.',
    ],
  },
  stays: {
    heading: 'This stays',
    items: [
      'Ingredient lists and facts we’ve already published. They don’t say they came from you. If a fact rests on a maker’s words or a link you sent, we may keep those with it.',
      'Anthropic’s copies of what Claude has read. It deletes them within 30 days, or later if they’re flagged as breaking its rules.',
    ],
  },
  after:
    'Then the app starts over, as if it were new. You pick your diets again, and it asks again before Claude reads anything. It gets a new ID when it next connects, with nothing under it.',
  yes: 'Delete my data',
  no: 'Keep it',
} as const;

export const DELETING = 'Deleting your data. This can take a minute.';

export interface Outcome {
  title: string;
  detail: string;
}

/**
 * Only once the server has said it's done. The phone has started over by then, so the first-run
 * screen shows it.
 */
export const DELETED: Outcome = {
  title: 'Your data is deleted',
  detail:
    'Your old ID, your photos, our record of them and your suggestions are gone from our server, apart from what we said would stay. This phone has started over too, so pick your diets to carry on. The app will ask again before Claude reads anything.',
};

/**
 * Clearing only this phone, as a fresh install: after an ID our server no longer accepts, or when
 * the phone has no ID, so there's nothing on the server the app can delete.
 */
export const CLEAR_PHONE = {
  /**
   * After an ID the server doesn't accept, below UNKNOWN_ID, which says what it clears and
   * doesn't claim the data is gone. No question follows.
   */
  also: 'Clear this phone too',
  /** The rest only for a phone without an ID (`Api.shopperId()` is null), in place of deleting. */
  title: 'Clear this phone?',
  detail:
    'Your diets, settings, overrides and recent scans, your answer about Claude, and the app’s copies of package photos go from this phone, and the app starts over as if it were new. This phone has no ID on our server now, so there’s nothing the app can delete there.',
  yes: 'Clear this phone',
  no: 'Keep it',
} as const;

/** On the first-run screen, once only the phone has been cleared. */
export const PHONE_CLEARED: Outcome = {
  title: 'This phone has started over',
  detail:
    'Your diets, settings, overrides, recent scans, answer about Claude and copies of package photos are gone from it. Pick your diets to carry on. The app will ask again before Claude reads anything.',
};

/**
 * Added to DELETED or PHONE_CLEARED when the phone's storage couldn't clear part of it. That part
 * is already gone from the screens, but could come back the next time the app opens.
 */
export const NOT_CLEARED =
  'This phone couldn’t clear all of it, so some may come back the next time you open the app. Deleting the app clears it for sure.';

/**
 * The server no longer accepts the ID, so nothing could be deleted with it (`unknown`). A deletion
 * whose answer got lost looks like this an hour later, but we can't be sure that's why, so the
 * phone isn't cleared by itself: CLEAR_PHONE.also offers it, with the ID still on screen to copy.
 */
export const UNKNOWN_ID: Outcome = {
  title: 'Our server doesn’t accept this ID any more',
  detail:
    'That’s what happens once the data under it is deleted. If you haven’t deleted it before, copy the ID and send it to us, so we can check. The privacy policy says where. This phone hasn’t been cleared: your diets, settings, overrides, recent scans and answer about Claude are still on it. Copy the ID before you clear it.',
};

const CARRIES_ON = 'It carries on from where it stopped.';

/**
 * It may not be done, so the shopper is asked to try again. An answer that got lost on the way looks
 * the same as a request that never arrived, so this doesn't say that nothing was deleted.
 */
export function notFinished(error: unknown): Outcome {
  const title = 'It isn’t finished yet';
  if (error instanceof ApiError) {
    if (error.kind === 'offline') {
      return {
        title,
        detail: `The connection dropped before our server said it was done. Check your signal and try again. ${CARRIES_ON}`,
      };
    }
    if (error.kind === 'timeout') {
      return {
        title,
        detail: `Our server took too long to say it was done. Check your signal and try again. ${CARRIES_ON}`,
      };
    }
    if (error.kind === 'config') return { title, detail: CONFIG_MESSAGE };
  }
  return {
    title,
    detail: `Something went wrong, so we may still have some of your data. Try again in a moment. ${CARRIES_ON}`,
  };
}

/**
 * How deleting ended: what to say, whether to offer to try again, and whether to offer to clear
 * the phone alone.
 */
export interface Ended {
  outcome: Outcome;
  again: boolean;
  offerClearing: boolean;
}

/** The deletion on its way, if there is one, and the ID it's for. */
let underWay: { shopper: string; ended: Promise<Ended> } | undefined;

/**
 * Asks our server to delete the shopper's data (`Api.deleteShopper` for the ID on screen), and
 * starts the phone over only once it has said it's done. Otherwise the phone stays as it is, so
 * "Try again" can finish the job, and an ID the server no longer accepts doesn't wipe the phone of
 * someone whose data may still be there.
 *
 * One at a time: asking again for the same ID while it's on its way (from the Privacy screen opened
 * a second time) gets the same answer, and the phone starts over once, so a late answer can't wipe
 * the diets someone has just picked. Another ID waits its turn, and doesn't run at all once the
 * first has started the phone over: the screen it came from is gone by then.
 */
export function deleteMyData(
  shopper: string,
  deleteShopper: (shopper: string) => Promise<'deleted' | 'unknown'>,
  startOver: () => void,
): Promise<Ended> {
  if (underWay?.shopper === shopper) return underWay.ended;
  const run = () => deleteThenStartOver(() => deleteShopper(shopper), startOver);
  const before = underWay?.ended;
  const ended = before
    ? before.then((first) => (first.outcome === DELETED ? first : run()))
    : run();
  const mine = {
    shopper,
    ended: ended.finally(() => {
      if (underWay === mine) underWay = undefined;
    }),
  };
  underWay = mine;
  return mine.ended;
}

/** Never throws, so the screen always gets an answer. */
async function deleteThenStartOver(
  deleteShopper: () => Promise<'deleted' | 'unknown'>,
  startOver: () => void,
): Promise<Ended> {
  let answer: 'deleted' | 'unknown';
  try {
    answer = await deleteShopper();
  } catch (error) {
    return { outcome: notFinished(error), again: true, offerClearing: false };
  }
  if (answer === 'unknown') return { outcome: UNKNOWN_ID, again: false, offerClearing: true };
  try {
    startOver();
  } catch (error) {
    // The server has deleted it all the same.
    console.warn('Could not start the phone over', error);
  }
  return { outcome: DELETED, again: false, offerClearing: false };
}
