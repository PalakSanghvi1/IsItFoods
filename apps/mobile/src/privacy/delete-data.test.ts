import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

import { ApiError, type ApiErrorKind } from '../api/supabase';
import {
  CLEAR_PHONE,
  DELETE_QUESTION,
  DELETED,
  deleteMyData,
  NOT_CLEARED,
  notFinished,
  PHONE_CLEARED,
  UNKNOWN_ID,
} from './delete-data';

/** What the phone keeps, in the words the app, the policy and docs/privacy.md use. */
const KEPT = /diets, settings, overrides.*recent.*Claude/;

describe('deleting what we have', () => {
  // If what's deleted changes, change docs/privacy-policy.md ("Deleting your data") to match.
  it('says what goes and what stays before anything is deleted', () => {
    const { goes, stays } = DELETE_QUESTION;
    expect(goes.items.join(' ')).toMatch(/ID.*photo.*record.*suggestions.*notes, links/);
    expect(goes.items.at(-1)).toMatch(/this phone/);
    expect(goes.items.at(-1)).toMatch(KEPT);
    expect(stays.items).toHaveLength(2);
    expect(stays.items[0]).toMatch(/published.*maker’s words or a link you sent/);
    expect(stays.items[1]).toMatch(/Anthropic.*30 days/);
  });

  it('says the app starts over, before and after', () => {
    expect(DELETE_QUESTION.after).toMatch(/starts over.*diets again.*asks again.*Claude/);
    expect(DELETED.detail).toMatch(/started over.*pick your diets.*ask again.*Claude/);
    // When the phone's storage couldn't clear part of it.
    expect(NOT_CLEARED).toMatch(/may come back.*Deleting the app clears it/);
  });

  it('says when the phone hasn’t been cleared, and what clearing it alone does', () => {
    expect(UNKNOWN_ID.detail).toMatch(/hasn’t been cleared/);
    expect(UNKNOWN_ID.detail).toMatch(KEPT);
    expect(UNKNOWN_ID.detail).toMatch(/Copy the ID before you clear it/);
    expect(CLEAR_PHONE.detail).toMatch(KEPT);
    expect(CLEAR_PHONE.detail).toMatch(/starts over.*nothing the app can delete there/);
    expect(PHONE_CLEARED.title).not.toMatch(/deleted/);
    expect(PHONE_CLEARED.detail).toMatch(/Pick your diets.*ask again.*Claude/);
  });

  it('says the same as the privacy policy', () => {
    const policy = readFileSync(
      new URL('../../../../docs/privacy-policy.md', import.meta.url),
      'utf8',
    );
    const deleting = /\*\*Deleting your data\.\*\*(.*)/.exec(policy)?.[1] ?? '';
    expect(deleting).toContain('My diets, then Privacy');
    expect(deleting).toContain(`"${DELETE_QUESTION.yes}"`);
    expect(deleting).toMatch(/ID.*photo.*record.*suggestions.*notes, links/);
    expect(deleting).toMatch(/published.*maker's words or a link you sent/);
    expect(deleting).toMatch(/clears your.*from your phone.*starts over/);
    expect(deleting).toMatch(KEPT);
    const privacy = readFileSync(new URL('../../../../docs/privacy.md', import.meta.url), 'utf8');
    expect(/\*\*On the phone,\*\*(.*)/.exec(privacy)?.[1]).toMatch(KEPT);
  });

  it('never says it’s deleted, or that nothing was, when it can’t know', () => {
    const errors: unknown[] = (
      ['offline', 'timeout', 'request', 'server', 'limit', 'config'] as ApiErrorKind[]
    ).map((kind) => new ApiError(kind, 'failed'));
    for (const error of [...errors, new Error('a bug')]) {
      const { title, detail } = notFinished(error);
      expect(title).toBe('It isn’t finished yet');
      expect(detail).not.toMatch(/is deleted|nothing (was|is|has been) deleted/i);
    }
    expect(notFinished(new ApiError('offline', '')).detail).toMatch(
      /connection dropped.*try again/,
    );
    expect(notFinished(new ApiError('timeout', '')).detail).toMatch(/too long.*try again/);
    expect(notFinished(new ApiError('server', '')).detail).toMatch(/may still have.*Try again/);
  });

  it('only says it’s deleted once it is, and sends someone whose ID is refused to us', () => {
    expect(DELETED.title).toBe('Your data is deleted');
    expect(UNKNOWN_ID.title).not.toMatch(/deleted/);
    expect(UNKNOWN_ID.detail).toMatch(/copy the ID and send it to us/);
  });

  describe('starting the phone over', () => {
    const run = (answer: () => Promise<'deleted' | 'unknown'>, shopper = 'phone-1') => {
      const startOver = vi.fn();
      return { startOver, ended: deleteMyData(shopper, answer, startOver) };
    };

    it('only once the server says it’s done', async () => {
      const { startOver, ended } = run(async () => 'deleted');
      expect(await ended).toEqual({ outcome: DELETED, again: false, offerClearing: false });
      expect(startOver).toHaveBeenCalledTimes(1);
    });

    it('not for an ID the server no longer accepts, but it offers to clear the phone', async () => {
      const { startOver, ended } = run(async () => 'unknown');
      expect(await ended).toEqual({ outcome: UNKNOWN_ID, again: false, offerClearing: true });
      expect(startOver).not.toHaveBeenCalled();
    });

    it('not while it may be unfinished, so trying again still works', async () => {
      for (const error of [new ApiError('offline', ''), new ApiError('server', ''), new Error()]) {
        const { startOver, ended } = run(() => Promise.reject(error));
        expect(await ended).toEqual({
          outcome: notFinished(error),
          again: true,
          offerClearing: false,
        });
        expect(startOver).not.toHaveBeenCalled();
      }
    });

    it('once, when it’s asked again while the first is on its way', async () => {
      let answer!: (value: 'deleted') => void;
      const deleteShopper = vi.fn(() => new Promise<'deleted'>((resolve) => (answer = resolve)));
      const first = run(deleteShopper);
      // The Privacy screen opened again, and "Delete my data" tapped again.
      const second = run(deleteShopper);
      answer('deleted');
      expect(await first.ended).toEqual(await second.ended);
      expect(deleteShopper).toHaveBeenCalledTimes(1);
      expect(first.startOver).toHaveBeenCalledTimes(1);
      expect(second.startOver).not.toHaveBeenCalled();

      // Once it has answered, a new one asks again.
      const third = run(async () => 'deleted');
      await third.ended;
      expect(third.startOver).toHaveBeenCalledTimes(1);
    });

    it('lets another ID wait its turn, and drops it once the first has started over', async () => {
      for (const firstAnswer of ['unknown', 'deleted'] as const) {
        let answer!: (value: 'deleted' | 'unknown') => void;
        const first = run(() => new Promise((resolve) => (answer = resolve)), 'old');
        const second = run(async () => 'deleted', 'new');
        answer(firstAnswer);
        await first.ended;
        const ended = await second.ended;
        if (firstAnswer === 'unknown') {
          expect(second.startOver).toHaveBeenCalledTimes(1);
        } else {
          // Its screen went with the start over: the phone starts over once.
          expect(ended).toEqual(await first.ended);
          expect(second.startOver).not.toHaveBeenCalled();
        }
      }
    });

    it('says it’s deleted even if starting the phone over fails', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const ended = deleteMyData(
        'phone-1',
        async () => 'deleted',
        () => {
          throw new Error('a bug');
        },
      );
      expect((await ended).outcome).toBe(DELETED);
      vi.restoreAllMocks();
    });
  });
});
