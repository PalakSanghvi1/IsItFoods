import { describe, expect, it } from 'vitest';

import { Api, ApiError, type Session } from '../api/supabase';
import { answerNow, permissionFrom } from '../privacy/ai-permission';
import {
  claudeReads,
  newRequestId,
  submitCorrection,
  submitErrorMessage,
  type Correction,
  type EvidencePhoto,
} from './submit';

const URL_ = 'https://project.supabase.co';
const NOW = 1_800_000_000_000;
const PHOTO: EvidencePhoto = { uri: 'file:///photos/reply.jpg', width: 900, height: 1600 };
const LIMIT = "You've reached the limit of 10 suggestions an hour. Try again in 12 minutes.";

/** The shopper said Claude may read what they send. */
const YES = permissionFrom(answerNow(true, new Date(NOW)))!;

/** A tiny JPEG, standing in for the photo file the app uploads (photo-file.ts). */
const jpeg = () => new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' });

const CORRECTION: Correction = {
  requestId: '11111111-2222-4333-8444-555555555555',
  barcode: '00012345678905',
  labelFingerprint: '0123456789abcdef',
  scope: 'product',
  ingredient: 'whey',
  comesFrom: 'fermentation_additive',
  link: 'https://example.com/reply',
  note: 'The maker said microbial rennet.',
  photo: PHOTO,
};

function api(answer: (form: FormData, url: string) => Response) {
  const calls: { url: string; form: FormData }[] = [];
  const session: Session = { accessToken: 't', refreshToken: 'r', expiresAt: NOW / 1000 + 3600 };
  const fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const call = { url: String(input), form: init.body as FormData };
    calls.push(call);
    return answer(call.form, call.url);
  }) as typeof globalThis.fetch;
  return {
    calls,
    api: new Api({
      url: URL_,
      key: 'k',
      fetch,
      store: { load: async () => session, save: async () => {}, clear: async () => {} },
      now: () => NOW,
    }),
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('submitCorrection', () => {
  const nothing = { photo: null, link: null, note: null };

  it.each([
    ['photo', { ...nothing, photo: PHOTO }],
    ['link', { ...nothing, link: CORRECTION.link }],
    ['note', { ...nothing, note: CORRECTION.note }],
  ])('sends no %s until the shopper has said Claude may read it', async (_, evidence) => {
    const { api: client, calls } = api(() => json({ submission_id: 'sub-1' }));
    const correction = { ...CORRECTION, ...evidence };
    expect(claudeReads(correction)).toBe(true);
    await expect(
      submitCorrection(client, correction, { photoPart: jpeg, permission: null }),
    ).rejects.toThrow('hasn’t said Claude can read this');
    expect(calls).toHaveLength(0);
    await submitCorrection(client, correction, { photoPart: jpeg, permission: YES });
    expect(calls).toHaveLength(1);
  });

  it('sends a claim without evidence either way, since Claude isn’t asked about it', async () => {
    const { api: client, calls } = api(() => json({ submission_id: 'sub-1' }));
    const correction = { ...CORRECTION, ...nothing };
    expect(claudeReads(correction)).toBe(false);
    await submitCorrection(client, correction, { photoPart: jpeg, permission: null });
    expect(calls).toHaveLength(1);
  });

  it('sends each field once, with the photo as a file', async () => {
    const { api: client, calls } = api(() =>
      json({ submission_id: 'sub-1', status: 'pending', direction: 'mixed', repeat: false }),
    );
    const sent = await submitCorrection(client, CORRECTION, { photoPart: jpeg, permission: YES });
    expect(sent).toEqual({ submissionId: 'sub-1' });
    expect(calls[0]!.url).toBe(`${URL_}/functions/v1/submit-correction`);
    const form = calls[0]!.form;
    expect(Object.fromEntries([...form.keys()].map((k) => [k, form.getAll(k).length]))).toEqual({
      request_id: 1,
      barcode: 1,
      label_fingerprint: 1,
      scope: 1,
      ingredient: 1,
      comes_from: 1,
      link: 1,
      note: 1,
      photo: 1,
    });
    expect(form.get('comes_from')).toBe('fermentation_additive');
    expect(form.get('label_fingerprint')).toBe('0123456789abcdef');
    expect(form.get('photo')).toBeInstanceOf(Blob);
  });

  it('leaves out what the shopper didn’t give', async () => {
    const { api: client, calls } = api(() => json({ submission_id: 'sub-2' }));
    await submitCorrection(
      client,
      { ...CORRECTION, comesFrom: null, link: null, photo: null, ingredient: null },
      { photoPart: jpeg, permission: YES },
    );
    expect([...calls[0]!.form.keys()].sort()).toEqual([
      'barcode',
      'label_fingerprint',
      'note',
      'request_id',
      'scope',
    ]);
  });

  it('throws on an answer that isn’t a submission', async () => {
    const { api: client } = api(() => json({ ok: true }));
    await expect(
      submitCorrection(client, CORRECTION, { photoPart: jpeg, permission: YES }),
    ).rejects.toThrow('Not a submission');
  });

  it('turns the limit into an ApiError with the server’s message', async () => {
    const { api: client } = api(() => json({ message: LIMIT }, 429));
    const error = await submitCorrection(client, CORRECTION, {
      photoPart: jpeg,
      permission: YES,
    }).catch((e: unknown) => e);
    expect(submitErrorMessage(error)).toBe(LIMIT);
  });
});

describe('submitErrorMessage', () => {
  it('says a lost connection may have sent it, and that sending again is safe', () => {
    expect(submitErrorMessage(new ApiError('offline', 'x'))).toMatch(/won’t be sent twice/);
    expect(submitErrorMessage(new ApiError('timeout', 'x'))).toMatch(/won’t be sent twice/);
  });

  it('shows the function’s own message for a suggestion it refused', () => {
    expect(
      submitErrorMessage(new ApiError('server', 'x', 422, 'Add evidence first: a photo.')),
    ).toBe('Add evidence first: a photo.');
    expect(submitErrorMessage(new ApiError('server', 'x', 500, 'Internal'))).toBe(
      'We couldn’t send your suggestion just now. Try again in a moment.',
    );
    expect(submitErrorMessage(new Error('boom'))).toBe(
      'We couldn’t send your suggestion just now. Try again in a moment.',
    );
  });
});

describe('newRequestId', () => {
  it('makes a version 4 UUID', () => {
    const id = newRequestId();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(newRequestId()).not.toBe(id);
    expect(newRequestId(() => 0.999999)).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff');
  });
});
