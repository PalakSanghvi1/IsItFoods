import { describe, expect, it } from 'vitest';

import {
  canRetry,
  isUnclear,
  listActions,
  photoStatus,
  savePart,
  type ReadState,
  type SaveState,
} from './compare';
import type { LabelRead } from './read-label';

const LIST = 'Wheat flour, sugar, palm oil, salt.';

function read(overrides: Partial<LabelRead> = {}): LabelRead {
  return {
    outcome: 'read',
    text: LIST,
    mayContain: [],
    unreadable: [],
    readId: 'read-1',
    remainingThisHour: null,
    ...overrides,
  };
}

const IDLE: SaveState = { kind: 'idle' };

describe('what the screen says about the photo', () => {
  it('says the photo stays on the phone while it asks', () => {
    expect(photoStatus({ kind: 'reading' }, true)).toEqual({
      title: 'Not sent yet',
      busy: false,
      tone: 'plain',
      lines: ['Your photo is only on this phone.'],
    });
  });

  it('shows a spinner while reading', () => {
    expect(photoStatus({ kind: 'reading' }, false)).toMatchObject({
      title: 'Reading the label',
      busy: true,
    });
  });

  it('asks the shopper to check a read against the package', () => {
    expect(photoStatus({ kind: 'read', read: read() }, false)).toMatchObject({
      title: 'Read from your photo',
      tone: 'plain',
      lines: ['Check that the list below matches the package.'],
    });
  });

  it('warns when parts were hard to read, and says which', () => {
    const state: ReadState = {
      kind: 'read',
      read: read({ outcome: 'unclear', readId: null, unreadable: ['The end is folded'] }),
    };
    const shown = photoStatus(state, false);
    expect(shown?.tone).toBe('warn');
    expect(shown?.title).toBe('Parts of the label were hard to read');
    expect(shown?.lines[0]).toBe('The end is folded');
  });

  it('covers a photo with no list, a failure, a no and a typed list', () => {
    expect(photoStatus({ kind: 'no_list' }, false)?.title).toBe('No ingredient list in this photo');
    expect(photoStatus({ kind: 'failed', message: 'No signal.', retry: true }, false)).toEqual({
      title: null,
      busy: false,
      tone: 'error',
      lines: ['No signal.'],
    });
    expect(photoStatus({ kind: 'declined' }, false)?.title).toBe('Your photo wasn’t sent');
    expect(photoStatus({ kind: 'typing' }, false)).toBeNull();
  });
});

describe('a read in doubt', () => {
  it('is unclear when Claude said so, or left something out', () => {
    expect(isUnclear(read())).toBe(false);
    expect(isUnclear(read({ outcome: 'unclear' }))).toBe(true);
    expect(isUnclear(read({ unreadable: ['A corner is torn'] }))).toBe(true);
  });
});

describe('the buttons under the list', () => {
  const failed: ReadState = { kind: 'failed', message: 'No signal.', retry: true };

  it('offers to fix a read, or take another photo', () => {
    expect(
      listActions({
        state: { kind: 'read', read: read() },
        editing: false,
        checked: LIST,
        save: IDLE,
      }),
    ).toEqual(['fix', 'another']);
  });

  it('hides "Fix the text" while editing or saving', () => {
    const state: ReadState = { kind: 'read', read: read() };
    expect(listActions({ state, editing: true, checked: LIST, save: IDLE })).toEqual(['another']);
    expect(listActions({ state, editing: false, checked: LIST, save: { kind: 'saving' } })).toEqual(
      ['another'],
    );
  });

  it('offers to try again after a failure that might pass', () => {
    expect(listActions({ state: failed, editing: false, checked: null, save: IDLE })).toEqual([
      'retry',
      'type',
      'another',
    ]);
    expect(canRetry({ ...failed, retry: false }, false, null)).toBe(false);
  });

  it('doesn’t try again over a list the shopper typed', () => {
    expect(canRetry(failed, true, null)).toBe(false);
    expect(canRetry(failed, false, LIST)).toBe(false);
  });

  it('offers to type the list when the photo has none', () => {
    expect(
      listActions({ state: { kind: 'no_list' }, editing: false, checked: null, save: IDLE }),
    ).toEqual(['type', 'another']);
    // Once they've typed it, they edit their own list.
    expect(
      listActions({ state: { kind: 'no_list' }, editing: false, checked: LIST, save: IDLE }),
    ).toEqual(['edit', 'another']);
  });

  it('offers to edit a typed list once it’s checked', () => {
    expect(
      listActions({ state: { kind: 'typing' }, editing: false, checked: LIST, save: IDLE }),
    ).toEqual(['edit']);
    expect(
      listActions({ state: { kind: 'declined' }, editing: true, checked: null, save: IDLE }),
    ).toEqual([]);
  });

  it('offers nothing while reading', () => {
    expect(
      listActions({ state: { kind: 'reading' }, editing: false, checked: null, save: IDLE }),
    ).toEqual([]);
  });
});

describe('saving the list for other shoppers', () => {
  const base = { read: read(), barcode: '012345678905', checked: LIST, editing: false, save: IDLE };

  it('asks whether a trusted read matches the package', () => {
    expect(savePart(base)).toEqual({
      kind: 'ask',
      question: 'Does this match the package?',
      text: 'If it matches word for word, save it so the next shopper gets an answer too.',
      button: 'This matches the package',
      saving: false,
      error: null,
    });
  });

  it('ignores spaces around the list', () => {
    expect(savePart({ ...base, checked: `  ${LIST}\n` })?.kind).toBe('ask');
  });

  it('shows it’s saving, and why it failed', () => {
    expect(savePart({ ...base, save: { kind: 'saving' } })).toMatchObject({
      button: 'Saving…',
      saving: true,
    });
    expect(savePart({ ...base, save: { kind: 'failed', message: 'No signal.' } })).toMatchObject({
      kind: 'ask',
      error: 'No signal.',
    });
  });

  it('keeps a fixed list for the shopper alone', () => {
    expect(savePart({ ...base, checked: 'Wheat flour, sugar.' })).toEqual({
      kind: 'fixed',
      text: 'You fixed the list, so it’s used for you only. Only a list as it was read can be saved.',
      error: null,
    });
  });

  it('thanks the shopper once it’s saved', () => {
    expect(savePart({ ...base, save: { kind: 'pending' } })).toMatchObject({
      kind: 'saved',
      title: 'Thanks, it’s saved',
    });
    expect(savePart({ ...base, save: { kind: 'published', shown: true } })).toEqual({
      kind: 'saved',
      title: 'Thanks, it’s saved for everyone',
      text: 'This is now the list other shoppers see for this product.',
    });
    expect(savePart({ ...base, save: { kind: 'published', shown: false } })).toMatchObject({
      text: 'A newer list for this product still comes first, so shoppers see that one for now.',
    });
  });

  it('asks the shopper to finish checking an edit first', () => {
    expect(savePart({ ...base, editing: true })).toEqual({
      kind: 'ask',
      question: 'Does this match the package?',
      text: 'Finish checking the list first.',
      button: null,
      saving: false,
      error: null,
    });
    // Even once it's saved, the thanks stay.
    expect(savePart({ ...base, editing: true, save: { kind: 'pending' } })?.kind).toBe('saved');
  });

  it('says nothing before a check, or when it can’t be saved', () => {
    expect(savePart({ ...base, checked: null })).toBeNull();
    expect(savePart({ ...base, barcode: undefined })).toBeNull();
    expect(savePart({ ...base, read: read({ readId: null }) })).toBeNull();
    expect(savePart({ ...base, read: null })).toBeNull();
  });
});
