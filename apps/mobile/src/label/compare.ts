/**
 * What the label screen says and offers while the shopper compares the list read from their photo
 * with the package (build plan step 4.6): how the read went, the buttons under the list, and
 * whether the list can be saved for other shoppers. The screen draws these as they are. Plain
 * TypeScript, so the tests run it in Node.
 */
import type { LabelRead } from './read-label';

export type ReadState =
  // Waits for the shopper's permission, and sends nothing until there is one (`asking`).
  | { kind: 'reading' }
  | { kind: 'read'; read: LabelRead }
  | { kind: 'no_list' }
  // `retry`: whether sending the same photo again might work.
  | { kind: 'failed'; message: string; retry: boolean }
  // The shopper said Claude can't read the photo, so it wasn't sent.
  | { kind: 'declined' }
  | { kind: 'typing' };

/** Saving a read for its product, once the shopper says it matches the package. */
export type SaveState =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'pending' }
  // Published for everyone; `shown` is false when a newer list still comes first.
  | { kind: 'published'; shown: boolean }
  | { kind: 'failed'; message: string };

/**
 * A read that may be incomplete: Claude leaves out what it couldn't read rather than guess, so the
 * shopper checks it against the package before any verdict shows.
 */
export function isUnclear(read: LabelRead): boolean {
  return read.outcome === 'unclear' || read.unreadable.length > 0;
}

/** What happened to the photo, under it. */
export interface PhotoStatus {
  title: string | null;
  /** Shown with a spinner, while the photo is being read. */
  busy: boolean;
  /** `warn` for a read in doubt, `error` for a failed one, which is announced. */
  tone: 'plain' | 'warn' | 'error';
  lines: string[];
}

/** What to say about the photo; nothing for a typed list. `asking`: waiting for permission. */
export function photoStatus(state: ReadState, asking: boolean): PhotoStatus | null {
  if (asking) {
    return status('Not sent yet', ['Your photo is only on this phone.']);
  }
  switch (state.kind) {
    case 'declined':
      return status('Your photo wasn’t sent', [
        'Type the list from the package instead. The app checks it on this phone.',
      ]);
    case 'reading':
      return { ...status('Reading the label', ['This takes a few seconds.']), busy: true };
    case 'read':
      if (isUnclear(state.read)) {
        return {
          title: 'Parts of the label were hard to read',
          busy: false,
          tone: 'warn',
          lines: [
            ...state.read.unreadable,
            'Compare the list below with the package, fill in anything missing, then check it. Or take a clearer photo.',
          ],
        };
      }
      return status('Read from your photo', ['Check that the list below matches the package.']);
    case 'no_list':
      return status('No ingredient list in this photo', [
        'Fit the whole list in the frame and try again.',
      ]);
    case 'failed':
      return { title: null, busy: false, tone: 'error', lines: [state.message] };
    case 'typing':
      return null;
  }
}

function status(title: string, lines: string[]): PhotoStatus {
  return { title, busy: false, tone: 'plain', lines };
}

/**
 * Whether "Try again" sends the same photo once more. Not while the shopper is typing, nor once
 * they've checked a list of their own, which a read would replace.
 */
export function canRetry(state: ReadState, editing: boolean, checked: string | null): boolean {
  return state.kind === 'failed' && state.retry && !editing && checked === null;
}

export type ListAction = 'retry' | 'fix' | 'type' | 'edit' | 'another';

export const LIST_ACTION_LABELS: Record<ListAction, string> = {
  retry: 'Try again',
  fix: 'Fix the text',
  type: 'Type the list',
  edit: 'Edit the list',
  another: 'Take another photo',
};

/** The lesser buttons under the list, in order. */
export function listActions(input: {
  state: ReadState;
  editing: boolean;
  checked: string | null;
  save: SaveState;
}): ListAction[] {
  const { state, editing, checked, save } = input;
  if (state.kind === 'typing' || state.kind === 'declined') return editing ? [] : ['edit'];
  if (state.kind === 'reading') return [];
  const actions: ListAction[] = [];
  if (canRetry(state, editing, checked)) actions.push('retry');
  // Not while saving: publishing opens the result, which would drop an edit.
  if (!editing && save.kind !== 'saving') {
    actions.push(state.kind === 'read' ? 'fix' : checked === null ? 'type' : 'edit');
  }
  actions.push('another');
  return actions;
}

/** Saving the list for other shoppers, under it. */
export type SavePart =
  // Ask whether the list matches the package; no button until the shopper has checked their edit.
  | {
      kind: 'ask';
      question: string;
      text: string;
      button: string | null;
      saving: boolean;
      error: string | null;
    }
  // The shopper fixed the list, so it's theirs alone.
  | { kind: 'fixed'; text: string; error: string | null }
  | { kind: 'saved'; title: string; text: string };

/**
 * What to say about saving the list: only a trusted read of a product's label can be saved, and
 * only as it was read.
 */
export function savePart(input: {
  read: LabelRead | null;
  barcode: string | undefined;
  checked: string | null;
  editing: boolean;
  save: SaveState;
}): SavePart | null {
  const { read, barcode, checked, editing, save } = input;
  if (!read || read.readId === null || barcode === undefined || checked === null) return null;
  if (save.kind === 'published') {
    return {
      kind: 'saved',
      title: 'Thanks, it’s saved for everyone',
      text: save.shown
        ? 'This is now the list other shoppers see for this product.'
        : 'A newer list for this product still comes first, so shoppers see that one for now.',
    };
  }
  if (save.kind === 'pending') {
    return {
      kind: 'saved',
      title: 'Thanks, it’s saved',
      text: 'Other shoppers will see this list once we’ve reviewed and approved it. Your verdict below already uses your photo.',
    };
  }
  const error = save.kind === 'failed' ? save.message : null;
  const question = 'Does this match the package?';
  if (editing) {
    return {
      kind: 'ask',
      question,
      text: 'Finish checking the list first.',
      button: null,
      saving: false,
      error,
    };
  }
  if (checked.trim() !== read.text?.trim()) {
    return {
      kind: 'fixed',
      text: 'You fixed the list, so it’s used for you only. Only a list as it was read can be saved.',
      error,
    };
  }
  return {
    kind: 'ask',
    question,
    text: 'If it matches word for word, save it so the next shopper gets an answer too.',
    button: save.kind === 'saving' ? 'Saving…' : 'This matches the package',
    saving: save.kind === 'saving',
    error,
  };
}
