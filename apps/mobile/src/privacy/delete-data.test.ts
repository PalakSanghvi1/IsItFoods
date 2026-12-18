import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { ApiError, type ApiErrorKind } from '../api/supabase';
import { DELETE_QUESTION, DELETED, notFinished, UNKNOWN_ID } from './delete-data';

describe('deleting what we have', () => {
  // If what's deleted changes, change docs/privacy-policy.md ("Deleting your data") to match.
  it('says what goes and what stays before anything is deleted', () => {
    const { goes, stays } = DELETE_QUESTION;
    expect(goes.items.join(' ')).toMatch(/ID.*photo.*record.*suggestions.*notes, links/);
    expect(stays.items[0]).toMatch(/published.*maker’s words or a link you sent/);
    expect(stays.items[1]).toMatch(/only on this phone/);
    expect(stays.items[2]).toMatch(/Anthropic.*30 days/);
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
});
