import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  approvalKey,
  buildRelease,
  checkApproval,
  knowledgeBase,
  labelFingerprint,
  labelPlaces,
  matchLabel,
  parseLabel,
  type ApprovalContext,
  type ApprovalEvidence,
  type ApprovalRule,
  type ShopperEvidence,
  type SourceRule,
} from '../../../packages/engine/src/index.ts';
import { handleAdminReview, rulesSeen, type Deps, type SubmissionFacts } from './handler.ts';

const OWNER = '00000000-0000-0000-0000-000000000001';
const SUBMISSION = '50000000-0000-0000-0000-000000000001';
const RULE = '30000000-0000-0000-0000-000000000001';
const REQUEST = '60000000-0000-0000-0000-000000000001';
const EVIDENCE = '40000000-0000-0000-0000-000000000001';
const BARCODE = '00012345678905';
const LIST = 'Wheat flour, cheese (milk, cultures, salt, enzymes), whey.';
const PRINT = labelFingerprint(LIST);
const RELEASE = buildRelease(knowledgeBase, []);

const ENZYMES: ApprovalRule = {
  ingredient: 'enzymes',
  within: 'cheese',
  comesFrom: ['fermentation_additive'],
};
/** It could be either. */
const OPEN: ApprovalRule = {
  ingredient: 'enzymes',
  within: 'cheese',
  comesFrom: ['slaughter', 'fermentation_additive'],
};
/** The maker uses both, and doesn't say which is in this product. */
const MIX: ApprovalRule = { ...OPEN, usesAll: true };
const EMAIL = { kind: 'manufacturer_statement' as const, date: '2026-10-20', own: null };

const SENT_PHOTO = { id: EVIDENCE, file_path: 'a/b.jpg', link: null, note: null };

const lookup = () => ({
  barcode: BARCODE,
  product: {
    name: 'Crackers',
    brand: 'Test brand',
    brand_id: null,
    product_line_id: null,
    manufacturer_id: null,
  },
  ingredients: { text: LIST, source: 'usda', source_date: '2026-04-01', fingerprint: PRINT },
});

const submission = (overrides: Partial<SubmissionFacts> = {}): SubmissionFacts => ({
  barcode: BARCODE,
  label_fingerprint: PRINT,
  evidence_id: EVIDENCE,
  evidence: { file_path: 'a/b.jpg', link: null, note: null },
  lookup: lookup(),
  ...overrides,
});

const write = () => vi.fn<Deps['approve']>(async () => ({ ok: true, result: { status: 'done' } }));

function deps(overrides: Partial<Deps> = {}) {
  const spies = {
    verifyCaller: vi.fn<Deps['verifyCaller']>(async () => OWNER),
    isAdmin: vi.fn<Deps['isAdmin']>(async () => true),
    loadSubmission: vi.fn<Deps['loadSubmission']>(async () => submission()),
    loadProduct: vi.fn<Deps['loadProduct']>(async () => lookup()),
    loadRule: vi.fn<Deps['loadRule']>(async () => null),
    loadRules: vi.fn<Deps['loadRules']>(async () => []),
    rulesState: vi.fn<Deps['rulesState']>(async () => 'state-1'),
    approve: write(),
    addRule: write(),
    recheckRule: write(),
    publishRules: write(),
    loadActiveRules: vi.fn<Deps['loadActiveRules']>(async () => []),
    findDone: vi.fn<Deps['findDone']>(async () => null),
    useQuota: vi.fn<Deps['useQuota']>(async () => ({
      ok: true,
      quota: { remaining_this_hour: 19 },
      spendId: 'spend-1',
    })),
    settleQuota: vi.fn<Deps['settleQuota']>(async () => {}),
    checkAgain: vi.fn<NonNullable<Deps['checkAgain']>>(async () => 'checked'),
    loadBrandRule: vi.fn<Deps['loadBrandRule']>(async () => null),
    loadBrandProducts: vi.fn<Deps['loadBrandProducts']>(async () => []),
    loadDrafts: vi.fn<Deps['loadDrafts']>(async () => []),
    loadMembers: vi.fn<Deps['loadMembers']>(async () => []),
    loadMembership: vi.fn<Deps['loadMembership']>(async () => null),
    storeBrandRule: write(),
    storeMembers: write(),
    activateMembers: write(),
    addException: write(),
    recheckMember: write(),
  };
  const all: Deps = {
    ...spies,
    loadRelease: async () => RELEASE,
    now: () => new Date('2026-11-24T12:00:00Z'),
    ...overrides,
  };
  return { all, spies };
}

/** What the page has the engine check before it sends anything. */
function seen(
  rules: ApprovalRule[],
  evidence: ApprovalEvidence = { ...EMAIL, photo: true, link: false, note: false },
  overrides: Partial<ApprovalContext> = {},
  theirs: ShopperEvidence | null = overrides.existing ? null : SENT_PHOTO,
  barcode: string | null = null,
) {
  const label = matchLabel(parseLabel(LIST), knowledgeBase);
  const list = { text: LIST, fingerprint: PRINT };
  const check = checkApproval(rules, evidence, {
    product: { barcode: BARCODE },
    list,
    label,
    places: labelPlaces(label, knowledgeBase),
    rules: [],
    kb: knowledgeBase,
    today: '2026-11-24',
    listChanged: false,
    existing: null,
    ...overrides,
  });
  return {
    confirmed: check.rules.map((r) => r.statement),
    key: approvalKey(check, list, RELEASE.version, evidence, theirs, barcode),
  };
}

const approval = (overrides: Record<string, unknown> = {}) => ({
  action: 'approve',
  submission_id: SUBMISSION,
  request_id: REQUEST,
  rules: [ENZYMES],
  evidence: EMAIL,
  ...seen([ENZYMES]),
  opened: true,
  note: null,
  ...overrides,
});

async function send(body: unknown, using: Deps, init: RequestInit = {}) {
  const res = await handleAdminReview(
    new Request('http://local/functions/v1/admin-review', {
      method: 'POST',
      headers: { Authorization: 'Bearer token', Origin: 'http://localhost:5190' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
      ...init,
    }),
    using,
  );
  const text = await res.text();
  return {
    status: res.status,
    origin: res.headers.get('Access-Control-Allow-Origin'),
    body: (text ? JSON.parse(text) : null) as Record<string, unknown> | null,
  };
}

/** Nothing that writes, or costs anything, was called. */
function expectNothingDone({ spies }: ReturnType<typeof deps>) {
  expect(spies.approve).not.toHaveBeenCalled();
  expect(spies.addRule).not.toHaveBeenCalled();
  expect(spies.recheckRule).not.toHaveBeenCalled();
  expect(spies.publishRules).not.toHaveBeenCalled();
  expect(spies.useQuota).not.toHaveBeenCalled();
  expect(spies.checkAgain).not.toHaveBeenCalled();
}

afterEach(() => void vi.restoreAllMocks());

describe('who may ask', () => {
  const bodies = [
    approval(),
    { action: 'add_rule', barcode: BARCODE, rules: [ENZYMES] },
    { action: 'recheck_rule', rule_id: RULE, barcode: BARCODE },
    { action: 'publish_rules', request_id: REQUEST, based_on: 'x', version: 'a'.repeat(16) },
    { action: 'check_again', submission_id: SUBMISSION },
  ];

  it('nobody without a session', async () => {
    for (const body of bodies) {
      const d = deps({ verifyCaller: async () => null });
      expect((await send(body, d.all)).status).toBe(401);
      expect(d.spies.isAdmin).not.toHaveBeenCalled();
      expect(d.spies.loadSubmission).not.toHaveBeenCalled();
      expectNothingDone(d);
    }
  });

  it('nobody but the owner, before anything is read', async () => {
    for (const body of bodies) {
      const d = deps({ isAdmin: async () => false });
      const { status, body: answer } = await send(body, d.all);
      expect(status).toBe(403);
      expect(answer).toMatchObject({ error: 'not_admin' });
      expect(d.spies.loadSubmission).not.toHaveBeenCalled();
      expect(d.spies.loadProduct).not.toHaveBeenCalled();
      expect(d.spies.loadRule).not.toHaveBeenCalled();
      expect(d.spies.findDone).not.toHaveBeenCalled();
      expectNothingDone(d);
    }
  });

  it('nobody when it can’t be told', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const noAnswer = async () => {
      throw new Error('no answer');
    };
    for (const overrides of [{ verifyCaller: noAnswer }, { isAdmin: noAnswer }]) {
      const d = deps(overrides);
      expect((await send(approval(), d.all)).status).toBe(500);
      expectNothingDone(d);
    }
  });
});

describe('the request', () => {
  it('is a POST with a JSON object that says what to do', async () => {
    const d = deps();
    expect((await send('', d.all, { method: 'PUT' })).status).toBe(405);
    for (const body of ['', 'nonsense', '[]', '"approve"', {}, { action: 'delete' }]) {
      expect((await send(body, d.all)).status).toBe(400);
    }
    expect((await send('x'.repeat(100_001), d.all)).status).toBe(413);
    expectNothingDone(d);
  });

  it('is only answered to the page’s own addresses', async () => {
    const { all } = deps();
    const origins = async (origin: string) => [
      (await send('', all, { method: 'OPTIONS', body: null, headers: { Origin: origin } })).origin,
      (await send(approval(), all, { headers: { Origin: origin } })).origin,
      (await send('', all, { headers: { Origin: origin } })).origin,
    ];
    for (const origin of [
      'http://localhost:5190',
      'http://127.0.0.1:5190',
      'https://fluffy-space-tribble-abc123-5190.app.github.dev',
    ]) {
      expect(await origins(origin)).toEqual([origin, origin, origin]);
    }
    for (const origin of [
      'http://localhost:5173',
      'https://example.com',
      'https://x-5190.app.github.dev.example.com',
      'https://example.com/-5190.app.github.dev',
      'null',
    ]) {
      expect(await origins(origin)).toEqual([null, null, null]);
    }
  });
});

describe('approving', () => {
  it('stores what the engine checked, with what it was judged with', async () => {
    const d = deps();
    const { status, body } = await send(approval({ note: 'Opened it.' }), d.all);
    expect(body).toEqual({ status: 'done' });
    expect(status).toBe(200);
    expect(d.spies.approve).toHaveBeenCalledTimes(1);
    const args = d.spies.approve.mock.calls[0]![0];
    expect(args).toMatchObject({
      reviewer: OWNER,
      submission: SUBMISSION,
      request_id: REQUEST,
      approved: [
        { ingredient: 'enzymes', within: 'cheese', comes_from: ['fermentation_additive'] },
      ],
      evidence: EMAIL,
      checked: {
        fingerprint: PRINT,
        format: 1,
        release: RELEASE.version,
        rules_state: 'state-1',
        evidence_id: EVIDENCE,
        evidence: { file_path: 'a/b.jpg', link: null, note: null },
      },
      note: 'Opened it.',
      details: {
        statements: seen([ENZYMES]).confirmed,
        opened_evidence: true,
        rules_seen: { count: 0, covering: [], stale: [], sources: {} },
      },
    });
    const { ingredients } = args.checked as { ingredients: string[] };
    expect(ingredients).toEqual(expect.arrayContaining(['enzymes', 'whey']));
    expect(d.spies.loadRules).toHaveBeenCalledWith(ingredients);
    // The state is read first, so a rule that changes while the engine runs is noticed.
    expect(d.spies.rulesState.mock.invocationCallOrder[0]!).toBeLessThan(
      d.spies.loadRules.mock.invocationCallOrder[0]!,
    );
  });

  const newList = LIST.replace('whey', 'gelatin');
  it.each<[string, Partial<Deps>]>([
    [
      'the list changed',
      {
        loadSubmission: async () =>
          submission({
            lookup: {
              ...lookup(),
              ingredients: {
                ...lookup().ingredients,
                text: newList,
                fingerprint: labelFingerprint(newList),
              },
            },
          }),
      },
    ],
    [
      'the ingredient database was published again',
      { loadRelease: async () => ({ ...RELEASE, version: 'another' }) },
    ],
    [
      'a rule was made that it would meet',
      {
        loadRules: async () => [
          {
            id: RULE,
            scope: 'product',
            scopeId: BARCODE,
            market: 'US',
            ingredient: 'enzymes',
            comesFrom: ['slaughter'],
            verifiedLabels: [{ product: BARCODE, fingerprint: PRINT }],
            evidence: { kind: 'manufacturer_statement', date: '2026-01-01' },
          },
        ],
      },
    ],
  ])('refuses when %s since the owner looked', async (_, overrides) => {
    const d = deps(overrides);
    const { status, body } = await send(approval(), d.all);
    expect(status).toBe(409);
    expect(body).toMatchObject({ error: 'changed' });
    expectNothingDone(d);
  });

  it('refuses evidence the owner didn’t confirm it with', async () => {
    const d = deps();
    for (const evidence of [
      { ...EMAIL, date: '2026-10-21' },
      { ...EMAIL, kind: 'certification' },
      { ...EMAIL, own: { link: 'https://example.com/other', note: '' } },
    ]) {
      expect((await send(approval({ evidence }), d.all)).status).toBe(409);
    }
    const other = deps({
      loadSubmission: async () =>
        submission({ evidence: { file_path: 'a/other.jpg', link: null, note: null } }),
    });
    expect((await send(approval(), other.all)).status).toBe(409);
    expectNothingDone(d);
    expectNothingDone(other);
  });

  it('refuses a rule the owner didn’t look at', async () => {
    const d = deps();
    const rules = [{ ...ENZYMES, comesFrom: ['plant'] }];
    expect((await send(approval({ rules }), d.all)).status).toBe(409);
    expectNothingDone(d);
  });

  it('refuses what the engine says can’t be approved, whatever the page says', async () => {
    const rules = [{ ...ENZYMES, comesFrom: ['dairy'] }];
    const d = deps();
    const { status, body } = await send(approval({ rules, ...seen(rules) }), d.all);
    expect(status).toBe(422);
    expect(body!.message).toMatch(/^Pick where/);
    expectNothingDone(d);
  });

  it('refuses a safer rule on a shopper’s word, whatever evidence the page says there is', async () => {
    const word = { file_path: null, link: null, note: 'Trust me.' };
    const d = deps({ loadSubmission: async () => submission({ evidence: word }) });
    const { key } = seen([ENZYMES], undefined, {}, { id: EVIDENCE, ...word });
    const { status, body } = await send(approval({ key }), d.all);
    expect(status).toBe(422);
    expect(body!.message).toMatch(/more than a shopper’s word/);
    expectNothingDone(d);
  });

  it('refuses a rule whose statement wasn’t confirmed, or evidence that wasn’t opened', async () => {
    const d = deps();
    for (const overrides of [
      { confirmed: [] },
      { confirmed: ['The enzymes come from plants.'] },
      { opened: false },
      { opened: 'yes' },
    ]) {
      const { body } = await send(approval(overrides), d.all);
      expect(body).toMatchObject({ error: 'not_confirmed' });
    }
    expectNothingDone(d);
  });

  it('takes the shopper’s evidence only for the list they were shown', async () => {
    const d = deps({ loadSubmission: async () => submission({ label_fingerprint: 'v2:old' }) });
    const { status, body } = await send(approval(), d.all);
    expect(status).toBe(422);
    expect(body!.message).toMatch(/list has changed since this was sent/);
    const evidence = { ...EMAIL, own: { link: 'https://example.com/new', note: '' } };
    const { key } = seen([ENZYMES], { ...evidence, photo: true, link: false, note: false });
    expect((await send(approval({ evidence, key }), d.all)).status).toBe(200);
    expect(d.spies.approve.mock.calls[0]![0]).toMatchObject({ evidence });
  });

  it('has nothing to approve without a suggestion or a list', async () => {
    const gone = deps({ loadSubmission: async () => null });
    expect((await send(approval(), gone.all)).status).toBe(404);
    for (const none of [null, { ...lookup(), ingredients: null }]) {
      const d = deps({ loadSubmission: async () => submission({ lookup: none }) });
      expect((await send(approval(), d.all)).status).toBe(422);
      expectNothingDone(d);
    }
  });

  it('refuses a request that isn’t whole', async () => {
    const d = deps();
    for (const overrides of [
      { submission_id: 'x' },
      { request_id: null },
      { key: undefined },
      { confirmed: 'all' },
      { rules: [] },
      { rules: [{ ...ENZYMES, comesFrom: [1] }] },
      { rules: [{ ...ENZYMES, within: 'cheese,id.gt.0' }] },
      { rules: [{ ...MIX, usesAll: 'yes' }] },
      { rules: [{ ...MIX, usesAll: false }] },
      { evidence: null },
      { evidence: { ...EMAIL, kind: 'rumor' } },
      { evidence: { ...EMAIL, own: {} } },
      { note: 'x'.repeat(2001) },
    ]) {
      expect((await send(approval(overrides), d.all)).status, JSON.stringify(overrides)).toBe(400);
    }
    expectNothingDone(d);
  });

  it('answers the first result when it’s sent again, without judging again', async () => {
    const done = { action: 'approve', submission_id: SUBMISSION, rule_id: RULE, rule_ids: [RULE] };
    const d = deps({ findDone: async () => done });
    expect((await send(approval(), d.all)).body).toEqual({
      status: 'approved',
      rule_ids: [RULE],
      repeat: true,
    });
    expect(d.spies.loadSubmission).not.toHaveBeenCalled();
    expectNothingDone(d);
    const other = deps({ findDone: async () => ({ ...done, submission_id: RULE }) });
    expect((await send(approval(), other.all)).status).toBe(400);
    expectNothingDone(other);
  });

  it('passes on the database’s refusal, and nothing about a failure', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const refusal = (code: string | null, message: string) =>
      send(approval(), deps({ approve: async () => ({ ok: false, code, message }) }).all);
    expect(await refusal('PT409', 'Already decided.')).toMatchObject({
      status: 409,
      body: { message: 'Already decided.' },
    });
    expect((await refusal('P0002', 'Gone.')).status).toBe(404);
    expect((await refusal('22023', 'Bad.')).status).toBe(422);
    expect((await refusal('42501', 'Not you.')).status).toBe(403);
    const failed = await refusal(null, 'a secret');
    expect(failed.status).toBe(500);
    expect(JSON.stringify(failed.body)).not.toContain('secret');
  });
});

describe('a rule without a suggestion', () => {
  const evidence = { ...EMAIL, own: { link: 'https://example.com/faq', note: 'Their site.' } };
  const none = { photo: false, link: false, note: false };
  const own = (
    rules = [ENZYMES],
    of: typeof EMAIL | typeof evidence = evidence,
    barcode = BARCODE,
  ) => seen(rules, { ...of, ...none }, {}, null, barcode);
  const body = (overrides: Record<string, unknown> = {}) => ({
    action: 'add_rule',
    barcode: BARCODE,
    request_id: REQUEST,
    rules: [ENZYMES],
    evidence,
    ...own(),
    opened: true,
    note: null,
    ...overrides,
  });

  it('stores what the engine checked, on the owner’s evidence, with what it was judged with', async () => {
    const d = deps();
    const { status, body: answer } = await send(body({ note: 'Read it.' }), d.all);
    expect(answer).toEqual({ status: 'done' });
    expect(status).toBe(200);
    expect(d.spies.loadProduct).toHaveBeenCalledWith(BARCODE);
    expect(d.spies.addRule).toHaveBeenCalledTimes(1);
    const args = d.spies.addRule.mock.calls[0]![0];
    expect(args).toMatchObject({
      reviewer: OWNER,
      barcode: BARCODE,
      request_id: REQUEST,
      approved: [
        { ingredient: 'enzymes', within: 'cheese', comes_from: ['fermentation_additive'] },
      ],
      evidence,
      checked: {
        fingerprint: PRINT,
        format: 1,
        release: RELEASE.version,
        rules_state: 'state-1',
      },
      note: 'Read it.',
      details: {
        statements: own().confirmed,
        opened_evidence: true,
        rules_seen: { count: 0, covering: [], stale: [], sources: {} },
      },
    });
    const { ingredients } = args.checked as { ingredients: string[] };
    expect(ingredients).toEqual(expect.arrayContaining(['enzymes', 'whey']));
    expect(d.spies.rulesState.mock.invocationCallOrder[0]!).toBeLessThan(
      d.spies.loadRules.mock.invocationCallOrder[0]!,
    );
    expect(d.spies.approve).not.toHaveBeenCalled();
    expect(d.spies.loadSubmission).not.toHaveBeenCalled();
  });

  const newList = LIST.replace('whey', 'gelatin');
  it.each<[string, Partial<Deps>]>([
    [
      'the list changed',
      {
        loadProduct: async () => ({
          ...lookup(),
          ingredients: {
            ...lookup().ingredients,
            text: newList,
            fingerprint: labelFingerprint(newList),
          },
        }),
      },
    ],
    [
      'the ingredient database was published again',
      { loadRelease: async () => ({ ...RELEASE, version: 'another' }) },
    ],
    [
      'a rule was made for the spot',
      {
        loadRules: async () => [
          {
            id: RULE,
            scope: 'product',
            scopeId: BARCODE,
            market: 'US',
            ingredient: 'enzymes',
            within: 'cheese',
            comesFrom: ['slaughter'],
            verifiedLabels: [{ product: BARCODE, fingerprint: PRINT }],
            evidence: { kind: 'manufacturer_statement', date: '2026-01-01' },
          },
        ],
      },
    ],
  ])('refuses when %s since the owner looked', async (_, overrides) => {
    const d = deps(overrides);
    const { status, body: answer } = await send(body(), d.all);
    expect(status).toBe(409);
    expect(answer).toMatchObject({ error: 'changed' });
    expectNothingDone(d);
  });

  it('stores that the maker uses all of the sources, and only when it’s said', async () => {
    const d = deps();
    expect((await send(body({ rules: [MIX], ...own([MIX]) }), d.all)).status).toBe(200);
    expect(d.spies.addRule.mock.calls[0]![0]).toMatchObject({
      approved: [
        {
          ingredient: 'enzymes',
          within: 'cheese',
          comes_from: ['slaughter', 'fermentation_additive'],
          uses_all: true,
        },
      ],
    });
    expect((await send(body({ rules: [OPEN], ...own([OPEN]) }), d.all)).status).toBe(200);
    expect(d.spies.addRule.mock.calls[1]![0].approved).toEqual([
      {
        ingredient: 'enzymes',
        within: 'cheese',
        comes_from: ['slaughter', 'fermentation_additive'],
      },
    ]);
    // The owner ticked one, and the other was sent.
    expect((await send(body({ rules: [MIX], ...own([OPEN]) }), d.all)).status).toBe(409);
    expect((await send(body({ rules: [OPEN], ...own([MIX]) }), d.all)).status).toBe(409);
    expect(d.spies.addRule).toHaveBeenCalledTimes(2);
  });

  it('refuses another product’s ticks, even with the same list', async () => {
    const d = deps();
    const other = '00098765432109';
    for (const overrides of [
      { key: own([ENZYMES], evidence, other).key },
      // A suggestion's, or an earlier rule's.
      { key: seen([ENZYMES], { ...evidence, ...none }, {}, null).key },
    ]) {
      expect((await send(body(overrides), d.all)).status).toBe(409);
    }
    expectNothingDone(d);
  });

  it('refuses evidence or a rule the owner didn’t look at', async () => {
    const d = deps();
    for (const overrides of [
      { evidence: { ...evidence, date: '2026-10-21' } },
      { evidence: { ...evidence, kind: 'certification' } },
      { evidence: { ...evidence, own: { link: 'https://example.com/other', note: '' } } },
      { rules: [{ ...ENZYMES, comesFrom: ['plant'] }] },
      { rules: [{ ...ENZYMES, within: null }] },
    ]) {
      expect((await send(body(overrides), d.all)).status, JSON.stringify(overrides)).toBe(409);
    }
    expectNothingDone(d);
  });

  it('needs the owner’s own evidence: there’s no shopper’s', async () => {
    const d = deps();
    const { status, body: answer } = await send(
      body({ evidence: EMAIL, ...own([ENZYMES], EMAIL) }),
      d.all,
    );
    expect(status).toBe(422);
    expect(answer!.message).toMatch(/No evidence/);
    const empty = { ...EMAIL, own: { link: ' ', note: '' } };
    expect((await send(body({ evidence: empty, ...own([ENZYMES], empty) }), d.all)).status).toBe(
      422,
    );
    expectNothingDone(d);
  });

  it('refuses a safer rule on a shopper’s word', async () => {
    const d = deps();
    const word = { ...evidence, kind: 'community_report' as const };
    const { status, body: answer } = await send(
      body({ evidence: word, ...seen([ENZYMES], { ...word, ...none }, {}, null, BARCODE) }),
      d.all,
    );
    expect(status).toBe(422);
    expect(answer!.message).toMatch(/more than a shopper’s word/);
    expectNothingDone(d);
  });

  it('refuses what the engine says can’t be, whatever the page says', async () => {
    const rules = [{ ...ENZYMES, comesFrom: ['dairy'] }];
    const d = deps();
    expect((await send(body({ rules, ...own(rules) }), d.all)).status).toBe(422);
    expectNothingDone(d);
  });

  it('refuses a rule whose statement wasn’t confirmed, or evidence that wasn’t opened', async () => {
    const d = deps();
    for (const overrides of [{ confirmed: [] }, { confirmed: ['Yes.'] }, { opened: false }]) {
      const { body: answer } = await send(body(overrides), d.all);
      expect(answer).toMatchObject({ error: 'not_confirmed' });
    }
    expectNothingDone(d);
  });

  it('has nothing to check without a list', async () => {
    for (const product of [null, { ...lookup(), ingredients: null }]) {
      const d = deps({ loadProduct: async () => product });
      expect((await send(body(), d.all)).status).toBe(422);
      expectNothingDone(d);
    }
  });

  it('refuses a request that isn’t whole', async () => {
    const d = deps();
    for (const overrides of [
      { barcode: undefined },
      { barcode: '012345678905' },
      { barcode: `${BARCODE}&x=1` },
      { request_id: 'x' },
      { key: undefined },
      { rules: [] },
      { rules: [{ ...ENZYMES, within: 'cheese,id.gt.0' }] },
      { evidence: null },
      { evidence: { ...evidence, own: {} } },
    ]) {
      expect((await send(body(overrides), d.all)).status, JSON.stringify(overrides)).toBe(400);
    }
    expect(d.spies.loadProduct).not.toHaveBeenCalled();
    expectNothingDone(d);
  });

  const done = { action: 'add_rule', submission_id: null, rule_id: RULE, rule_ids: [RULE] };
  const repeated = {
    reviewer: OWNER,
    barcode: BARCODE,
    request_id: REQUEST,
    approved: [{ ingredient: 'enzymes', within: 'cheese', comes_from: ['fermentation_additive'] }],
    evidence,
    // Nothing the database could take for a list it was checked against.
    checked: {},
    note: null,
    details: {},
  };

  it('leaves a request that’s sent again to the database, without judging again', async () => {
    const d = deps({ findDone: async () => done });
    expect((await send(body(), d.all)).status).toBe(200);
    expect(d.spies.loadProduct).not.toHaveBeenCalled();
    expect(d.spies.addRule.mock.calls).toEqual([[repeated]]);
  });

  it('and one whose other try was stored while this one was judged', async () => {
    const findDone = vi.fn<Deps['findDone']>(async () => done).mockResolvedValueOnce(null);
    const d = deps({ findDone, loadRelease: async () => ({ ...RELEASE, version: 'another' }) });
    expect((await send(body(), d.all)).status).toBe(200);
    expect(findDone).toHaveBeenCalledTimes(2);
    expect(d.spies.addRule.mock.calls).toEqual([[repeated]]);
  });

  it('passes on the database’s refusal', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const refusal = (code: string, message: string) =>
      send(body(), deps({ addRule: async () => ({ ok: false, code, message }) }).all);
    expect(await refusal('PT409', 'Stored already.')).toMatchObject({
      status: 409,
      body: { error: 'changed', message: 'Stored already.' },
    });
    expect((await refusal('22023', 'Bad.')).status).toBe(422);
    expect((await refusal('42501', 'Not you.')).status).toBe(403);
  });
});

describe('checking a rule again', () => {
  const existing: SourceRule = {
    id: RULE,
    scope: 'product',
    scopeId: BARCODE,
    market: 'US',
    ingredient: 'enzymes',
    within: 'cheese',
    comesFrom: ['fermentation_additive'],
    verifiedLabels: [{ product: BARCODE, fingerprint: 'v2:old' }],
    evidence: { kind: 'manufacturer_statement', date: '2026-01-01' },
  };
  const evidence = { ...EMAIL, own: { link: '', note: 'They wrote again.' } };
  const body = (overrides: Record<string, unknown> = {}) => ({
    action: 'recheck_rule',
    rule_id: RULE,
    barcode: BARCODE,
    request_id: REQUEST,
    evidence,
    ...seen(
      [ENZYMES],
      { ...evidence, photo: false, link: false, note: false },
      { rules: [existing], existing, listChanged: true },
    ),
    opened: true,
    note: null,
    ...overrides,
  });
  const ruleDeps = () =>
    deps({ loadRule: async () => existing, loadRules: async () => [existing] });

  it('stores it on new evidence, against the list now', async () => {
    const d = ruleDeps();
    const { status, body: answer } = await send(body(), d.all);
    expect(answer).toEqual({ status: 'done' });
    expect(status).toBe(200);
    expect(d.spies.recheckRule.mock.calls[0]![0]).toMatchObject({
      reviewer: OWNER,
      rule: RULE,
      barcode: BARCODE,
      evidence,
      checked: { fingerprint: PRINT, rules_state: 'state-1' },
    });
    expect(d.spies.approve).not.toHaveBeenCalled();
  });

  it('keeps that the maker uses all of the sources', async () => {
    const was: SourceRule = { ...existing, comesFrom: MIX.comesFrom, usesAll: true };
    const d = deps({ loadRule: async () => was, loadRules: async () => [was] });
    const judged = seen(
      [MIX],
      { ...evidence, photo: false, link: false, note: false },
      { rules: [was], existing: was, listChanged: true },
    );
    expect((await send(body(judged), d.all)).status).toBe(200);
    expect(d.spies.recheckRule.mock.calls[0]![0]).toMatchObject({
      details: { statements: [expect.stringContaining('the maker uses all of these')] },
    });
  });

  it('refuses the evidence it had, and a rule that isn’t active', async () => {
    const d = ruleDeps();
    const old = { ...EMAIL, photo: false, link: false, note: false };
    const { key } = seen([ENZYMES], old, { rules: [existing], existing, listChanged: true });
    expect((await send(body({ evidence: EMAIL, key }), d.all)).status).toBe(422);
    expectNothingDone(d);
    const gone = deps();
    expect((await send(body(), gone.all)).status).toBe(404);
    expectNothingDone(gone);
  });

  it('refuses a request that isn’t whole', async () => {
    const d = ruleDeps();
    for (const overrides of [{ rule_id: 'x' }, { barcode: '123' }, { barcode: `${BARCODE}&x=1` }]) {
      expect((await send(body(overrides), d.all)).status).toBe(400);
    }
    expectNothingDone(d);
  });
});

describe('checking a suggestion again', () => {
  const body = { action: 'check_again', submission_id: SUBMISSION };

  it('runs the pre-check as the owner, on a quota of their own', async () => {
    const d = deps();
    expect(await send(body, d.all)).toMatchObject({
      status: 200,
      body: { outcome: 'checked', quota: { remaining_this_hour: 19 } },
    });
    // With the run reserved from the daily budget, which it settles itself.
    expect(d.spies.checkAgain).toHaveBeenCalledWith(SUBMISSION, OWNER, 'spend-1');
    expect(d.spies.settleQuota).not.toHaveBeenCalled();
    expect(d.spies.useQuota.mock.invocationCallOrder[0]!).toBeLessThan(
      d.spies.checkAgain.mock.invocationCallOrder[0]!,
    );
  });

  it('a run that didn’t start gives back its reservation from the daily budget', async () => {
    const d = deps({ checkAgain: vi.fn(async () => 'skipped') });
    expect(await send(body, d.all)).toMatchObject({ status: 200, body: { outcome: 'skipped' } });
    expect(d.spies.settleQuota).toHaveBeenCalledExactlyOnceWith('spend-1', 0);
  });

  it('stops at the limit, with its message as it is', async () => {
    const d = deps({
      useQuota: async () => ({
        ok: false,
        response: new Response('{"message":"Try again in 5 minutes."}', { status: 429 }),
      }),
    });
    expect(await send(body, d.all)).toMatchObject({
      status: 429,
      body: { message: 'Try again in 5 minutes.' },
    });
    expect(d.spies.checkAgain).not.toHaveBeenCalled();
  });

  it('uses no quota without a Claude key, or for nothing', async () => {
    const d = deps({ checkAgain: null });
    expect((await send(body, d.all)).status).toBe(503);
    expect(d.spies.useQuota).not.toHaveBeenCalled();
    const other = deps();
    expect((await send({ ...body, submission_id: 'x' }, other.all)).status).toBe(400);
    expectNothingDone(other);
  });
});

describe('publishing rules', () => {
  const ACTIVE: SourceRule = {
    id: RULE,
    scope: 'product',
    scopeId: BARCODE,
    market: 'US',
    ingredient: 'enzymes',
    within: 'cheese',
    comesFrom: ['fermentation_additive'],
    verifiedLabels: [{ product: BARCODE, fingerprint: PRINT }],
    evidence: { kind: 'manufacturer_statement', date: '2026-10-20' },
  };
  const NEXT = buildRelease(knowledgeBase, [ACTIVE]);
  const publish = (overrides: Record<string, unknown> = {}) => ({
    action: 'publish_rules',
    request_id: REQUEST,
    based_on: RELEASE.version,
    version: NEXT.version,
    ...overrides,
  });
  const withRule = (overrides: Partial<Deps> = {}) =>
    deps({ loadActiveRules: async () => [ACTIVE], ...overrides });

  it('sends the database the rules the engine checked, and the version of exactly that', async () => {
    const { all, spies } = withRule();
    const res = await send(publish(), all);
    expect(res.status).toBe(200);
    expect(spies.publishRules).toHaveBeenCalledExactlyOnceWith({
      reviewer: OWNER,
      request_id: REQUEST,
      based_on: RELEASE.version,
      release_format: 1,
      new_version: NEXT.version,
      checked_rules: [ACTIVE],
    });
  });

  it('puts the rules and their labels in the order the database has them', async () => {
    const other: SourceRule = { ...ACTIVE, id: '20000000-0000-0000-0000-000000000001' };
    const labels = [
      { product: '00098765432109', fingerprint: 'x' },
      { product: BARCODE, fingerprint: PRINT },
    ];
    const brand: SourceRule = { ...ACTIVE, scope: 'brand', scopeId: 'b', verifiedLabels: labels };
    delete other.within;
    const { all, spies } = withRule({ loadActiveRules: async () => [brand, other] });
    const version = buildRelease(knowledgeBase, [other, brand]).version;
    expect((await send(publish({ version }), all)).status).toBe(200);
    const [{ checked_rules }] = spies.publishRules.mock.calls[0] as [
      { checked_rules: SourceRule[] },
    ];
    expect(checked_rules.map((r) => r.id)).toEqual([other.id, RULE]);
    expect(checked_rules[1]!.verifiedLabels.map((l) => l.product)).toEqual([
      BARCODE,
      '00098765432109',
    ]);
  });

  it('publishes nothing when the release or a rule isn’t what was on screen', async () => {
    for (const wrong of [{ based_on: 'ffffffffffffffff' }, { version: 'ffffffffffffffff' }]) {
      const { all, spies } = withRule();
      const res = await send(publish(wrong), all);
      expect([res.status, (res.body as { error: string }).error]).toEqual([409, 'changed']);
      expect(spies.publishRules).not.toHaveBeenCalled();
    }
    const { all, spies } = withRule({ loadActiveRules: async () => [] });
    expect((await send(publish(), all)).status).toBe(409);
    expect(spies.publishRules).not.toHaveBeenCalled();
  });

  it('publishes nothing that a phone would refuse, and says why', async () => {
    const unknown = { ...ACTIVE, ingredient: 'zorblin' };
    const { all, spies } = withRule({ loadActiveRules: async () => [unknown] });
    const version = buildRelease(knowledgeBase, [unknown]).version;
    const res = await send(publish({ version }), all);
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({
      error: 'cannot_publish',
      message: expect.stringContaining('zorblin'),
    });
    expect(spies.publishRules).not.toHaveBeenCalled();
  });

  it('needs a request id, and what was on screen', async () => {
    for (const wrong of [
      { request_id: 'x' },
      { request_id: undefined },
      { based_on: 1 },
      { version: undefined },
      { version: 'newest' },
    ]) {
      const { all, spies } = withRule();
      expect((await send(publish(wrong), all)).status, JSON.stringify(wrong)).toBe(400);
      expect(spies.publishRules).not.toHaveBeenCalled();
    }
  });

  it('lets the database answer a request that’s done, whatever has been published since', async () => {
    const done = { action: 'publish_rules', submission_id: null, rule_id: null, rule_ids: [] };
    const { all, spies } = withRule({
      findDone: async () => done,
      loadRelease: async () => {
        throw new Error('not needed');
      },
    });
    expect((await send(publish({ request_id: REQUEST.toUpperCase() }), all)).status).toBe(200);
    expect(spies.publishRules.mock.calls[0]![0]).toMatchObject({
      request_id: REQUEST,
      new_version: NEXT.version,
      checked_rules: [],
    });

    // And one that another try of it publishes just now.
    const findDone = vi.fn<Deps['findDone']>().mockResolvedValueOnce(null).mockResolvedValue(done);
    const late = withRule({ findDone, loadRelease: async () => NEXT });
    expect((await send(publish(), late.all)).status).toBe(200);
    expect(late.spies.publishRules).toHaveBeenCalledOnce();
  });

  it('passes on what the database refuses', async () => {
    const { all } = withRule({
      publishRules: async () => ({
        ok: false,
        code: 'PT409',
        message: 'Phones already have every rule as it is.',
      }),
    });
    const res = await send(publish(), all);
    expect([res.status, res.body]).toEqual([
      409,
      { error: 'changed', message: 'Phones already have every rule as it is.' },
    ]);
  });
});

describe('what the log keeps of the rules judged with', () => {
  const rule = (id: string, overrides: Partial<SourceRule> = {}): SourceRule => ({
    id,
    scope: 'product',
    scopeId: BARCODE,
    market: 'US',
    ingredient: 'enzymes',
    comesFrom: ['fermentation_additive'],
    verifiedLabels: [{ product: BARCODE, fingerprint: PRINT }],
    evidence: { kind: 'manufacturer_statement', date: '2026-01-01' },
    ...overrides,
  });
  const product = { barcode: BARCODE, brand: 'brand-1' };
  const elsewhere = (id: string, i: number, overrides: Partial<SourceRule> = {}) =>
    rule(id, {
      scopeId: `0001234567890${i}`,
      verifiedLabels: [{ product: `0001234567890${i}`, fingerprint: 'v2:other' }],
      ...overrides,
    });

  it('is the product’s own rules in full, and of the others only where they say it comes from', () => {
    const own = rule('own', { ingredient: 'whey', comesFrom: ['dairy'] });
    const brand = rule('brand', { scope: 'brand', scopeId: 'brand-1', verifiedLabels: [] });
    const stale = rule('stale', {
      ingredient: 'cheese',
      verifiedLabels: [{ product: BARCODE, fingerprint: 'v2:older' }],
    });
    const abroad = rule('abroad', { market: 'CA' });
    const others = [
      elsewhere('a', 1, { comesFrom: ['fermentation_additive', 'plant'] }),
      elsewhere('b', 2, { comesFrom: ['plant', 'fermentation_additive'] }),
      elsewhere('c', 3, { ingredient: 'sugar', comesFrom: ['plant'] }),
    ];
    const seen = rulesSeen([own, brand, stale, abroad, ...others], product, PRINT, null);
    expect(seen.count).toBe(7);
    expect(seen.covering).toEqual([own, brand, stale, abroad]);
    expect(seen.stale).toEqual(['stale']);
    // Another product's rule is read by the check, and so counted, but only what it says is kept.
    expect(seen.sources).toEqual({
      enzymes: [['fermentation_additive', 'plant']],
      sugar: [['plant']],
    });
    expect(JSON.stringify(seen)).not.toContain('v2:other');
  });

  it('tells the maker using all of them from leaving them open', () => {
    const both = { comesFrom: ['slaughter', 'fermentation_additive'] };
    const others = [elsewhere('a', 1, both), elsewhere('b', 2, { ...both, usesAll: true })];
    expect(rulesSeen(others, product, PRINT, null).sources).toEqual({
      enzymes: [
        ['fermentation_additive', 'slaughter'],
        ['fermentation_additive', 'slaughter', 'uses_all'],
      ],
    });
  });

  it('leaves out the rule being checked again, as the check does', () => {
    const other = elsewhere('other', 4);
    expect(rulesSeen([other], product, PRINT, other).sources).toEqual({});
    expect(rulesSeen([other], product, PRINT, null).sources).toEqual({
      enzymes: [['fermentation_additive']],
    });
  });
});
