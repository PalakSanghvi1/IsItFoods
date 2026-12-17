import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
  AI_NOTICE,
  AI_NOTICE_VERSION,
  answerNow,
  choiceFrom,
  noticeTitle,
  permissionFrom,
  readAnswer,
} from './ai-permission';

const NOW = new Date('2026-12-17T10:00:00Z');
/** An answer as it comes back from the phone's storage. */
const saved = (allowed: boolean, changes: Record<string, unknown> = {}) =>
  readAnswer(JSON.parse(JSON.stringify({ ...answerNow(allowed, NOW), ...changes })));

describe('the answer about Claude', () => {
  it('gives permission only after a yes', () => {
    expect(permissionFrom(null)).toBeNull();
    expect(choiceFrom(null)).toBe('unasked');
    expect(permissionFrom(answerNow(true, NOW))).not.toBeNull();
    expect(permissionFrom(answerNow(false, NOW))).toBeNull();
  });

  it('is remembered, yes or no', () => {
    expect(choiceFrom(saved(true))).toBe('allowed');
    expect(permissionFrom(saved(true))).not.toBeNull();
    expect(choiceFrom(saved(false))).toBe('declined');
    expect(permissionFrom(saved(false))).toBeNull();
  });

  it.each([AI_NOTICE_VERSION - 1, AI_NOTICE_VERSION + 1])(
    'counts as none when it was to version %i of the notice, so the app asks again',
    (version) => {
      for (const allowed of [true, false]) {
        expect(saved(allowed, { version })).toBeNull();
        // Also one that didn't come through readAnswer.
        const answer = { ...answerNow(allowed, NOW), version };
        expect(choiceFrom(answer)).toBe('unasked');
        expect(permissionFrom(answer)).toBeNull();
      }
    },
  );

  it.each([
    undefined,
    null,
    true,
    'yes',
    [],
    {},
    { version: AI_NOTICE_VERSION },
    { version: AI_NOTICE_VERSION, allowed: 'true', answeredAt: NOW.toISOString() },
    { version: AI_NOTICE_VERSION, allowed: 1, answeredAt: NOW.toISOString() },
    { version: String(AI_NOTICE_VERSION), allowed: true, answeredAt: NOW.toISOString() },
    { version: AI_NOTICE_VERSION, allowed: true },
  ])('counts as none when what’s saved is %j', (value) => {
    expect(readAnswer(value)).toBeNull();
  });
});

describe('the notice', () => {
  // Shoppers agree to these words. If what's sent or who gets it changes, raise AI_NOTICE_VERSION,
  // so everyone is asked again, and change docs/privacy-policy.md to match. A change of wording
  // alone only needs this updated.
  it('says what shoppers agreed to in version 1', () => {
    expect(AI_NOTICE_VERSION).toBe(1);
    expect(AI_NOTICE).toMatchInlineSnapshot(`
      {
        "ifNot": "We ask once, for both. After a no, nothing goes to Claude. You can still scan, search and type a list, but not send most suggestions, since they need evidence. Change your answer any time in My diets, under Privacy.",
        "paragraphs": [
          "Claude is an AI service made by Anthropic. When you photograph an ingredient list, the app sends the photo to our server and to Claude, which reads the list.",
          "When you suggest a correction, Claude reads your photo, your note and the page you link to, with what you say about the ingredient and the product’s name and list, to help us check it.",
          "Claude doesn’t get your diets or your ID, and our own rules decide your verdict. Anthropic deletes what we send within 30 days, or later if it’s flagged as breaking its rules, and doesn’t train its AI on it.",
          "We keep label photos privately for up to a year, and suggestions until you ask us to delete them.",
        ],
        "title": "Can Claude read what you send?",
      }
    `);
  });

  it('tells someone who said no why they see it again', () => {
    expect(noticeTitle('unasked')).toBe(AI_NOTICE.title);
    expect(noticeTitle('declined')).toBe('You said no before. Can Claude read what you send?');
  });

  it('names who reads it, as the privacy policy does', () => {
    const text = AI_NOTICE.paragraphs.join(' ');
    const policy = readFileSync(
      new URL('../../../../docs/privacy-policy.md', import.meta.url),
      'utf8',
    );
    for (const said of ['Claude', 'Anthropic', 'within 30 days']) {
      expect(text).toContain(said);
      expect(policy).toContain(said);
    }
  });
});
