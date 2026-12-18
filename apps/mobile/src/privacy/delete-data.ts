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
      'On this phone: your diets, settings and recent scans, and your answer about Claude.',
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
 * Added to DELETED when the phone's storage couldn't clear part of it. That part is already gone
 * from the screens, but could come back the next time the app opens.
 */
export const NOT_CLEARED =
  'This phone couldn’t clear all of it, so some may come back the next time you open the app. Deleting the app clears it for sure.';

/**
 * The server no longer accepts the ID, so nothing could be deleted with it (`unknown`). A deletion
 * whose answer got lost looks like this an hour later, but we can't be sure that's why.
 */
export const UNKNOWN_ID: Outcome = {
  title: 'Our server doesn’t accept this ID any more',
  detail:
    'That’s what happens once the data under it is deleted. If you haven’t deleted it before, copy the ID and send it to us, so we can check. The privacy policy says where.',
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

/** How deleting ended: what to say, whether to offer to try again, and whether the phone starts over. */
export interface Ended {
  outcome: Outcome;
  again: boolean;
  startOver: boolean;
}

/**
 * Asks our server to delete the shopper's data (`Api.deleteShopper` for the id on screen). The phone
 * starts over only once the server has said it's done. Otherwise it stays as it is, so "Try again"
 * can finish the job, and an id the server no longer accepts doesn't wipe the phone of someone whose
 * data may still be there.
 */
export async function deleteMyData(
  deleteShopper: () => Promise<'deleted' | 'unknown'>,
): Promise<Ended> {
  let answer: 'deleted' | 'unknown';
  try {
    answer = await deleteShopper();
  } catch (error) {
    return { outcome: notFinished(error), again: true, startOver: false };
  }
  return answer === 'deleted'
    ? { outcome: DELETED, again: false, startOver: true }
    : { outcome: UNKNOWN_ID, again: false, startOver: false };
}
