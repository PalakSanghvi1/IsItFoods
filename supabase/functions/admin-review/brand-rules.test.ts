import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildRelease,
  checkMember,
  draftsKey,
  knowledgeBase,
  labelFingerprint,
  memberRules,
  readMember,
  recheckMember,
  RELEASE_FORMAT,
  type BrandEvidence,
  type BrandRule,
  type MemberCheck,
  type MemberContext,
  type MemberProduct,
  type SourceRule,
} from '../../../packages/engine/src/index.ts';
import {
  MAX_MEMBERS,
  memberProduct,
  type ProductFacts,
  type StoredBrandRule,
} from './brand-rules.ts';
import { handleAdminReview, type Deps, type DoneRequest } from './handler.ts';

const OWNER = '00000000-0000-0000-0000-000000000001';
const BRAND_RULE = '7000000a-0000-0000-0000-000000000001';
// With letters, so a request id sent in upper case is seen to be lower-cased.
const REQUEST = '6000000a-0000-0000-0000-00000000000b';
const MEMBER_1 = '3000000a-0000-0000-0000-000000000001';
const MEMBER_2 = '3000000b-0000-0000-0000-000000000002';
const HAND_RULE = '3000000c-0000-0000-0000-000000000003';
const DRAFT_1 = '8000000a-0000-0000-0000-000000000001';
const DRAFT_2 = '8000000b-0000-0000-0000-000000000002';
const DRAFT_3 = '8000000c-0000-0000-0000-000000000003';

// In barcode order.
const CRACKERS = '00012345678905';
const TWISTS = '00012345678912';
const B3 = '00012345678929';
const B4 = '00012345678936';
const B5 = '00012345678943';
const B6 = '00012345678950';
const B7 = '00012345678967';
const B8 = '00012345678974';
const B9 = '00012345678981';
const STORE = '00412345678901';

const LIST = 'Wheat flour, cheese (milk, cultures, salt, enzymes), whey.';
const PRINT = labelFingerprint(LIST);
const TWISTS_LIST = 'Crackers (wheat flour, cheese (milk, enzymes)), sugar, salt.';
const ANIMAL = 'Wheat flour, cheese (milk, cultures, salt, animal enzymes), whey.';
const NO_CHEESE = 'Wheat flour, sugar, salt.';

const RELEASE = buildRelease(knowledgeBase, []);
const NOW = new Date('2026-11-24T12:00:00Z');
const TODAY = '2026-11-24';

const EVIDENCE: BrandEvidence = {
  kind: 'manufacturer_statement',
  date: '2026-10-20',
  link: 'https://example.com/statement',
  note: null,
};
const RULE: BrandRule = {
  brandTexts: ['test brand'],
  brandOwners: ['test foods inc.'],
  market: 'US',
  ingredient: 'enzymes',
  within: 'cheese',
  comesFrom: ['fermentation_additive'],
  evidence: { kind: 'manufacturer_statement', date: '2026-10-20' },
  exceptions: [],
};

/** The id the database gives a brand rule's exception. */
const exceptionId = (i: number) => `72000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`;

function brand(
  overrides: {
    status?: StoredBrandRule['status'];
    rule?: Partial<BrandRule>;
    evidence?: Partial<BrandEvidence>;
  } = {},
): StoredBrandRule {
  return {
    id: BRAND_RULE,
    name: 'Test Brand',
    status: overrides.status ?? 'active',
    rule: { ...RULE, ...overrides.rule },
    evidence: { ...EVIDENCE, ...overrides.evidence },
    exceptionIds: (overrides.rule?.exceptions ?? []).map((_, i) => exceptionId(i)),
  };
}

/** A product as brand_product_facts has it, with its list unless `text` is null. */
function facts(
  barcode: string,
  { text = LIST, ...overrides }: Partial<ProductFacts> & { text?: string | null } = {},
): ProductFacts {
  return {
    barcode,
    found: true,
    market: 'US',
    name: 'Cheese crackers',
    brand_name: 'Test Brand',
    brand_owner: 'Test Foods Inc.',
    off: null,
    product: {
      name: 'Cheese crackers',
      brand: 'Test Brand',
      size: '8 oz',
      brand_id: null,
      product_line_id: null,
      manufacturer_id: null,
    },
    ingredients:
      text === null
        ? null
        : {
            text,
            source: 'usda',
            source_date: '2026-04-01',
            fingerprint: labelFingerprint(text),
          },
    ...overrides,
  };
}

/** brand_product_facts' answer for a barcode we have nothing for. */
const missing = (barcode: string): ProductFacts => ({
  barcode,
  found: false,
  market: 'US',
  name: null,
  brand_name: null,
  brand_owner: null,
  off: null,
  product: {
    name: null,
    brand: null,
    size: null,
    brand_id: null,
    product_line_id: null,
    manufacturer_id: null,
  },
  ingredients: null,
});

const CATALOG = [facts(CRACKERS), facts(TWISTS, { name: 'Cheddar twists', text: TWISTS_LIST })];

const write = () => vi.fn<Deps['approve']>(async () => ({ ok: true, result: { status: 'done' } }));

function deps(overrides: Partial<Deps> = {}, catalog: ProductFacts[] = CATALOG) {
  const spies = {
    verifyCaller: vi.fn<Deps['verifyCaller']>(async () => OWNER),
    isAdmin: vi.fn<Deps['isAdmin']>(async () => true),
    loadSubmission: vi.fn<Deps['loadSubmission']>(async () => null),
    loadProduct: vi.fn<Deps['loadProduct']>(async () => null),
    loadRule: vi.fn<Deps['loadRule']>(async () => null),
    loadRelease: vi.fn<Deps['loadRelease']>(async () => RELEASE),
    loadRules: vi.fn<Deps['loadRules']>(async () => []),
    rulesState: vi.fn<Deps['rulesState']>(async () => 'state-1'),
    loadActiveRules: vi.fn<Deps['loadActiveRules']>(async () => []),
    approve: write(),
    addRule: write(),
    recheckRule: write(),
    publishRules: write(),
    findDone: vi.fn<Deps['findDone']>(async () => null),
    useQuota: vi.fn<Deps['useQuota']>(async () => ({
      ok: true,
      quota: { remaining_this_hour: 19 },
      spendId: 'spend-1',
    })),
    settleQuota: vi.fn<Deps['settleQuota']>(async () => {}),
    checkAgain: vi.fn<NonNullable<Deps['checkAgain']>>(async () => 'checked'),
    loadBrandRule: vi.fn<Deps['loadBrandRule']>(async () => brand()),
    // As brand_product_facts answers: every barcode asked for, and lists only when asked.
    loadBrandProducts: vi.fn<Deps['loadBrandProducts']>(async (barcodes, withLists) =>
      barcodes.map((b) => {
        const found = catalog.find((f) => f.barcode === b) ?? missing(b);
        return withLists ? found : { ...found, ingredients: null };
      }),
    ),
    loadDrafts: vi.fn<Deps['loadDrafts']>(async () => []),
    loadMembers: vi.fn<Deps['loadMembers']>(async () => []),
    loadMembership: vi.fn<Deps['loadMembership']>(async () => null),
    storeBrandRule: vi.fn<Deps['storeBrandRule']>(async () => ({
      ok: true,
      result: { status: 'draft', brand_rule_id: BRAND_RULE, repeat: false },
    })),
    // Stores every product it's sent, as store_brand_rule_members answers.
    storeMembers: vi.fn<Deps['storeMembers']>(async (args) => ({
      ok: true,
      result: {
        products: (args.members as { barcode: string }[]).map((m, i) => ({
          barcode: m.barcode,
          outcome: 'stored',
          rule_id: `stored-${i + 1}`,
        })),
      },
    })),
    activateMembers: write(),
    addException: write(),
    recheckMember: write(),
  };
  const all: Deps = { ...spies, now: () => NOW, ...overrides };
  return { all, spies };
}

async function send(body: unknown, using: Deps) {
  const res = await handleAdminReview(
    new Request('http://local/functions/v1/admin-review', {
      method: 'POST',
      headers: { Authorization: 'Bearer token', Origin: 'http://localhost:5190' },
      body: JSON.stringify(body),
    }),
    using,
  );
  const text = await res.text();
  return {
    status: res.status,
    body: (text ? JSON.parse(text) : null) as Record<string, unknown> | null,
  };
}

/** No database function that writes was called. */
function expectNothingStored({ spies }: ReturnType<typeof deps>) {
  expect(spies.storeBrandRule).not.toHaveBeenCalled();
  expect(spies.storeMembers).not.toHaveBeenCalled();
  expect(spies.activateMembers).not.toHaveBeenCalled();
  expect(spies.addException).not.toHaveBeenCalled();
  expect(spies.recheckMember).not.toHaveBeenCalled();
  expect(spies.recheckRule).not.toHaveBeenCalled();
}

/** A product as the admin page reads it from what the database gives it, by hand. */
const asMember = (f: ProductFacts): MemberProduct => ({
  facts: {
    barcode: f.barcode,
    market: f.market,
    name: f.name,
    brandName: f.brand_name,
    brandOwner: f.brand_owner,
    off: f.off,
  },
  product: {
    barcode: f.barcode,
    ...(f.product.brand_id !== null && { brand: f.product.brand_id }),
    ...(f.product.product_line_id !== null && { productLine: f.product.product_line_id }),
    ...(f.product.manufacturer_id !== null && { manufacturer: f.product.manufacturer_id }),
  },
  list: f.ingredients && { text: f.ingredients.text, fingerprint: f.ingredients.fingerprint },
});

const read = (f: ProductFacts) => readMember(asMember(f), knowledgeBase);

/**
 * What the page has the engine work out for a product before it sends it, with the active rules
 * for any of the batch's ingredients (`rules`), as admin-review loads them.
 */
function looked(
  product: ProductFacts,
  { rules = [], ...context }: Partial<MemberContext> = {},
  stored: StoredBrandRule = brand(),
): MemberCheck {
  const one = read(product);
  return checkMember(stored.rule, stored.evidence, one, {
    rules: memberRules(rules, stored.rule, one),
    members: new Set(),
    kb: knowledgeBase,
    release: RELEASE.version,
    today: TODAY,
    ...context,
  });
}

/** What the page sends for a product: its barcode, and the key of what the owner saw. */
function shown(product: ProductFacts, context: Partial<MemberContext> = {}, stored = brand()) {
  const result = looked(product, context, stored);
  return { barcode: product.barcode, key: 'key' in result ? result.key : '0000000000000000' };
}

/** The statements the owner ticks for these products. */
const statements = (...results: MemberCheck[]) =>
  results.flatMap((r) => ('check' in r ? r.check.rules.map((c) => c.statement) : []));

/** What the log keeps about a product that's ready. */
function logged(result: MemberCheck, opened: boolean, covering: string[] = []) {
  if (result.state !== 'ready') throw new Error(`Not ready: ${result.state}`);
  const [rule] = result.check.rules;
  return {
    statement: rule!.statement,
    direction: rule!.direction,
    safer_for: rule!.saferFor,
    stricter_for: rule!.stricterFor,
    related: rule!.related.map((r) => ({ kind: r.kind, rule_id: r.ruleId })),
    changes: result.check.effects
      .filter((e) => e.before !== e.after)
      .map((e) => [e.diet, e.preset, e.before, e.after]),
    opened_evidence: opened,
    covering,
    key: result.key,
  };
}

const refusedBy = async (
  body: unknown,
  name: keyof Deps,
  code: string | null,
  message: string,
  overrides: Partial<Deps> = {},
) => send(body, deps({ ...overrides, [name]: async () => ({ ok: false, code, message }) }).all);

afterEach(() => void vi.restoreAllMocks());

describe('reading a product', () => {
  it('takes its names, brands and maker, and only the ids it has', () => {
    const f = facts(CRACKERS, {
      off: { name: 'Cheese Crackers', brands: 'Test Brand, Other' },
      product: { ...facts(CRACKERS).product, brand_id: 'brand-1', manufacturer_id: 'maker-1' },
    });
    expect(memberProduct(f)).toEqual({
      facts: {
        barcode: CRACKERS,
        market: 'US',
        name: 'Cheese crackers',
        brandName: 'Test Brand',
        brandOwner: 'Test Foods Inc.',
        off: { name: 'Cheese Crackers', brands: 'Test Brand, Other' },
      },
      product: { barcode: CRACKERS, brand: 'brand-1', manufacturer: 'maker-1' },
      list: { text: LIST, fingerprint: PRINT },
    });
    expect(memberProduct(facts(CRACKERS, { text: null })).list).toBeNull();
  });
});

describe('who may ask', () => {
  const bodies = [
    { action: 'write_brand_rule', request_id: REQUEST },
    { action: 'store_members', brand_rule_id: BRAND_RULE, members: [] },
    { action: 'activate_members', brand_rule_id: BRAND_RULE, request_id: REQUEST, drafts: '0:x' },
    { action: 'add_exception', brand_rule_id: BRAND_RULE, request_id: REQUEST },
    { action: 'recheck_member', rule_id: MEMBER_1, request_id: REQUEST },
  ];

  it('nobody but the owner, before anything is read', async () => {
    for (const body of bodies) {
      for (const overrides of [
        { verifyCaller: async () => null },
        { isAdmin: async () => false },
      ] as Partial<Deps>[]) {
        const d = deps(overrides);
        expect((await send(body, d.all)).status, body.action).toBeOneOf([401, 403]);
        expect(d.spies.findDone).not.toHaveBeenCalled();
        expect(d.spies.loadBrandRule).not.toHaveBeenCalled();
        expect(d.spies.loadBrandProducts).not.toHaveBeenCalled();
        expect(d.spies.loadMembership).not.toHaveBeenCalled();
        expect(d.spies.loadRelease).not.toHaveBeenCalled();
        expectNothingStored(d);
      }
    }
  });
});

describe('writing a brand rule', () => {
  const RULE_SENT = {
    name: 'Test Brand',
    brand_texts: ['test brand'],
    brand_owners: ['test foods inc.'],
    ingredient: 'enzymes',
    within: 'cheese',
    comes_from: ['fermentation_additive'],
  };
  const EVIDENCE_SENT = {
    kind: 'manufacturer_statement',
    date: '2026-10-20',
    link: 'https://example.com/statement',
    note: 'Their FAQ, under “Cheese”.',
  };
  const EXCEPTIONS_SENT = [
    { barcode: B9, why: 'evidence', note: 'Their statement leaves it out.' },
    { words: 'Reserve', why: 'look_alike', note: 'Another recipe.' },
  ];
  const writing = (overrides: Record<string, unknown> = {}) => ({
    action: 'write_brand_rule',
    request_id: REQUEST.toUpperCase(),
    brand_rule: RULE_SENT,
    evidence: EVIDENCE_SENT,
    exceptions: EXCEPTIONS_SENT,
    ...overrides,
  });
  const ruleWith = (changes: Record<string, unknown>) =>
    writing({ brand_rule: { ...RULE_SENT, ...changes } });
  const evidenceWith = (changes: Record<string, unknown>) =>
    writing({ evidence: { ...EVIDENCE_SENT, ...changes } });

  it('stores it as the database takes it, with the request id in lower case', async () => {
    const d = deps();
    const { status, body } = await send(writing(), d.all);
    expect(status).toBe(200);
    expect(body).toEqual({ status: 'draft', brand_rule_id: BRAND_RULE, repeat: false });
    expect(d.spies.storeBrandRule).toHaveBeenCalledExactlyOnceWith({
      reviewer: OWNER,
      request_id: REQUEST,
      rule: RULE_SENT,
      evidence: EVIDENCE_SENT,
      exceptions: EXCEPTIONS_SENT,
    });
    expect(d.spies.storeMembers).not.toHaveBeenCalled();
  });

  it('takes a rule for an ingredient anywhere, and no exceptions', async () => {
    const d = deps();
    const lecithin = { ingredient: 'lecithin', within: null, comes_from: ['plant'] };
    expect((await send(ruleWith(lecithin), d.all)).status).toBe(200);
    expect((await send(writing({ exceptions: undefined }), d.all)).status).toBe(200);
    expect(d.spies.storeBrandRule.mock.calls.map(([args]) => args)).toMatchObject([
      { rule: { ...RULE_SENT, ...lecithin }, exceptions: EXCEPTIONS_SENT },
      { rule: RULE_SENT, exceptions: [] },
    ]);
  });

  it('takes one that says the maker uses all of the sources, even every one there is', async () => {
    const d = deps();
    const both = { comes_from: ['slaughter', 'fermentation_additive'], uses_all: true };
    const every = { comes_from: ['slaughter', 'fermentation_additive', 'plant'], uses_all: true };
    expect((await send(ruleWith(both), d.all)).status).toBe(200);
    expect((await send(ruleWith(every), d.all)).status).toBe(200);
    expect(d.spies.storeBrandRule.mock.calls.map(([args]) => args)).toMatchObject([
      { rule: { ...RULE_SENT, ...both } },
      { rule: { ...RULE_SENT, ...every } },
    ]);
  });

  it('takes the evidence as a note alone, or a link alone', async () => {
    const d = deps();
    for (const evidence of [
      { link: null, note: 'They wrote back on 20 October.' },
      { link: 'https://example.com/faq', note: null },
    ]) {
      expect((await send(evidenceWith(evidence), d.all)).status).toBe(200);
    }
    expect(d.spies.storeBrandRule.mock.calls[0]![0]).toMatchObject({
      evidence: { ...EVIDENCE_SENT, link: null, note: 'They wrote back on 20 October.' },
    });
  });

  it.each<[string, Record<string, unknown>, RegExp]>([
    [
      'a label’s own wording',
      evidenceWith({ kind: 'label_qualifier' }),
      /^Only a maker’s statement or a certification can make a brand rule\.$/,
    ],
    [
      'a shopper’s word',
      evidenceWith({ kind: 'community_report' }),
      /^Only a maker’s statement or a certification can make a brand rule\.$/,
    ],
    ['evidence dated tomorrow', evidenceWith({ date: '2026-11-25' }), /date is in the future/],
    ['evidence without a real date', evidenceWith({ date: '2026-02-30' }), /Give the date/],
    ['no link or note', evidenceWith({ link: ' ', note: '' }), /a link or a note/],
    ['a link that isn’t a web address', evidenceWith({ link: 'example.com/x' }), /web address/],
    [
      'brand names not in lower case',
      ruleWith({ brand_texts: ['Test Brand'] }),
      /Brand names are kept in lower case/,
    ],
    [
      'a maker with spacing at one end',
      ruleWith({ brand_owners: ['test foods inc. '] }),
      /Makers are kept in lower case/,
    ],
    [
      'a brand name twice',
      ruleWith({ brand_texts: ['test brand', 'test brand'] }),
      /Brand names are listed once each/,
    ],
    ['no brand names', ruleWith({ brand_texts: [] }), /at least one of the brand’s names/],
    ['no name for the brand', ruleWith({ name: '  ' }), /Give the brand’s name/],
    ['an unknown ingredient', ruleWith({ ingredient: 'zorblin' }), /Unknown ingredient "zorblin"/],
    ['an unknown spot', ruleWith({ within: 'zorblin' }), /Unknown ingredient "zorblin"/],
    [
      'every place the ingredient comes from',
      ruleWith({ comes_from: ['slaughter', 'fermentation_additive', 'plant'] }),
      /every place it can come from/,
    ],
    [
      'a place the ingredient doesn’t come from',
      ruleWith({ comes_from: ['dairy'] }),
      /from the places our database lists/,
    ],
    ['nowhere', ruleWith({ comes_from: [] }), /Say where the ingredient comes from/],
    ['a mix of one source', ruleWith({ uses_all: true }), /at least two/],
    [
      'a mix on a certification',
      writing({
        brand_rule: {
          ...RULE_SENT,
          comes_from: ['slaughter', 'fermentation_additive'],
          uses_all: true,
        },
        evidence: { ...EVIDENCE_SENT, kind: 'certification' },
      }),
      /Only a statement from the maker can say it uses all of these/,
    ],
    [
      'an exception without a note',
      writing({ exceptions: [{ barcode: B9, why: 'evidence', note: ' ' }] }),
      /Give each exception why, and a note/,
    ],
    [
      'an exception without a reason the database knows',
      writing({ exceptions: [{ barcode: B9, why: 'because', note: 'Not ours.' }] }),
      /Give each exception why, and a note/,
    ],
    [
      'an exception whose words have no letter',
      writing({ exceptions: [{ words: '!!', why: 'look_alike', note: 'Not ours.' }] }),
      /no letter or digit/,
    ],
  ])('refuses %s, whatever the page says', async (_, body, message) => {
    const d = deps();
    const { status, body: answer } = await send(body, d.all);
    expect(status).toBe(422);
    expect(answer).toMatchObject({
      error: 'cannot_approve',
      message: expect.stringMatching(message),
    });
    expectNothingStored(d);
  });

  it('says each problem once', async () => {
    const { body } = await send(
      writing({
        exceptions: [
          { barcode: B8, why: 'evidence', note: '' },
          { barcode: B9, why: 'evidence', note: '' },
        ],
      }),
      deps().all,
    );
    expect(body!.message).toBe('Give each exception why, and a note.');
  });

  it('refuses a request that isn’t whole', async () => {
    const d = deps();
    for (const body of [
      writing({ request_id: undefined }),
      writing({ request_id: 'x' }),
      writing({ brand_rule: null }),
      writing({ brand_rule: [RULE_SENT] }),
      ruleWith({ name: 1 }),
      ruleWith({ brand_texts: 'test brand' }),
      ruleWith({ brand_owners: [1] }),
      ruleWith({ ingredient: undefined }),
      ruleWith({ ingredient: 'Enzymes' }),
      ruleWith({ ingredient: 'enzymes,id.gt.0' }),
      ruleWith({ within: 'cheese,id.gt.0' }),
      ruleWith({ within: 1 }),
      ruleWith({ comes_from: 'plant' }),
      ruleWith({ comes_from: ['Plant'] }),
      ruleWith({ uses_all: 'true' }),
      ruleWith({ uses_all: false }),
      writing({ evidence: null }),
      evidenceWith({ kind: 'rumor' }),
      evidenceWith({ date: 20261020 }),
      evidenceWith({ link: 1 }),
      evidenceWith({ note: undefined }),
      writing({ exceptions: 'none' }),
      writing({ exceptions: [{ barcode: B9, words: 'x', why: 'evidence', note: 'Both.' }] }),
      writing({ exceptions: [{ barcode: '123', why: 'evidence', note: 'Short.' }] }),
      writing({ exceptions: [{ barcode: B9, why: 'evidence' }] }),
      writing({ exceptions: [{ words: 'x'.repeat(201), why: 'look_alike', note: 'Long.' }] }),
      writing({
        exceptions: Array.from({ length: 501 }, () => ({
          words: 'x',
          why: 'look_alike',
          note: 'n',
        })),
      }),
    ]) {
      expect((await send(body, d.all)).status, JSON.stringify(body).slice(0, 200)).toBe(400);
    }
    expect(d.spies.loadRelease).not.toHaveBeenCalled();
    expectNothingStored(d);
  });

  it('passes on the database’s refusal', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const stored = 'This was stored already, before you changed it. Look at it again.';
    expect(await refusedBy(writing(), 'storeBrandRule', 'PT409', stored)).toEqual({
      status: 409,
      body: { error: 'changed', message: stored },
    });
    expect((await refusedBy(writing(), 'storeBrandRule', '22023', 'Bad.')).status).toBe(422);
    expect((await refusedBy(writing(), 'storeBrandRule', '42501', 'Not you.')).status).toBe(403);
    const failed = await refusedBy(writing(), 'storeBrandRule', null, 'a secret');
    expect(failed.status).toBe(500);
    expect(JSON.stringify(failed.body)).not.toContain('secret');
  });
});

describe('storing a batch of products', () => {
  const crackers = CATALOG[0]!;
  const twists = CATALOG[1]!;
  const batch = (overrides: Record<string, unknown> = {}) => ({
    action: 'store_members',
    brand_rule_id: BRAND_RULE,
    members: [shown(crackers), shown(twists)],
    confirmed: statements(looked(crackers), looked(twists)),
    opened: true,
    left_out: [],
    ...overrides,
  });

  it('stores each product with what the engine judged it with', async () => {
    const d = deps();
    const { status, body } = await send(batch(), d.all);
    expect(status).toBe(200);
    expect(body).toEqual({
      products: [
        { barcode: CRACKERS, outcome: 'stored', rule_id: 'stored-1' },
        { barcode: TWISTS, outcome: 'stored', rule_id: 'stored-2' },
      ],
      left_out: 0,
    });
    expect(d.spies.loadBrandProducts).toHaveBeenCalledExactlyOnceWith([CRACKERS, TWISTS], true);
    expect(d.spies.loadMembers).toHaveBeenCalledWith(BRAND_RULE);

    const ingredients = [...new Set([...read(crackers).ingredients, ...read(twists).ingredients])];
    // Sorted, and every product's: sugar is only on the twists' list and whey on the crackers'.
    expect(ingredients.sort()).toEqual(expect.arrayContaining(['enzymes', 'sugar', 'whey']));
    expect(d.spies.storeMembers).toHaveBeenCalledExactlyOnceWith({
      reviewer: OWNER,
      brand_rule: BRAND_RULE,
      checked: {
        format: RELEASE_FORMAT,
        release: RELEASE.version,
        ingredients,
        rules_state: 'state-1',
      },
      members: [crackers, twists].map((f) => ({
        barcode: f.barcode,
        fingerprint: f.ingredients!.fingerprint,
        key: shown(f).key,
        ingredients: read(f).ingredients,
        product: { brand_id: null, product_line_id: null, manufacturer_id: null },
        details: logged(looked(f), true),
      })),
      exceptions_seen: [],
      left_out: [],
      dropped: [],
    });
    expect(d.spies.rulesState).toHaveBeenCalledWith(ingredients);
    expect(d.spies.loadRules).toHaveBeenCalledWith(ingredients);
    // The state is read first, so a rule that changes while the engine runs is noticed.
    expect(d.spies.rulesState.mock.invocationCallOrder[0]!).toBeLessThan(
      d.spies.loadRules.mock.invocationCallOrder[0]!,
    );
  });

  it('says why each product it can’t take is left out, and stores the rest', async () => {
    const catalog = [
      facts(CRACKERS),
      facts(TWISTS, { brand_name: 'Other Brand' }),
      facts(B3, { brand_owner: 'Other Foods LLC' }),
      facts(STORE),
      facts(B4, { text: null }),
      facts(B5, { text: NO_CHEESE }),
      facts(B6, { text: ANIMAL }),
      facts(B7),
    ];
    const animal = looked(catalog[6]!);
    expect(animal.state).toBe('refused');
    const d = deps({}, catalog);
    const { status, body } = await send(
      batch({
        members: [
          ...catalog.slice(1, 7).map((f) => shown(f)),
          // Looked at before the ingredient database was published again.
          shown(catalog[7]!, { release: 'older' }),
          { barcode: B8, key: '0000000000000000' },
          shown(catalog[0]!),
        ],
        confirmed: statements(looked(catalog[0]!)),
      }),
      d.all,
    );
    expect(status).toBe(200);
    expect(body).toEqual({
      // In barcode order, the database's with the engine's.
      products: [
        { barcode: CRACKERS, outcome: 'stored', rule_id: 'stored-1' },
        { barcode: TWISTS, outcome: 'not_taken_in', why: 'brand' },
        { barcode: B3, outcome: 'not_taken_in', why: 'maker' },
        { barcode: B4, outcome: 'no_list' },
        { barcode: B5, outcome: 'not_at_spot' },
        { barcode: B6, outcome: 'refused', problems: (animal as { problems: string[] }).problems },
        { barcode: B7, outcome: 'changed' },
        { barcode: B8, outcome: 'not_found' },
        { barcode: STORE, outcome: 'not_taken_in', why: 'store_barcode' },
      ],
      left_out: 0,
    });
    const [args] = d.spies.storeMembers.mock.calls[0]!;
    expect(args.members).toEqual([
      expect.objectContaining({ barcode: CRACKERS, key: shown(catalog[0]!).key }),
    ]);
    // Every other product it was sent, so no draft of one from an earlier try is left behind.
    expect([...(args.dropped as string[])].sort()).toEqual([TWISTS, B3, B4, B5, B6, B7, B8, STORE]);
  });

  it('sends the ids it judged each product with', async () => {
    const ids = {
      brand_id: '9000000a-0000-0000-0000-000000000001',
      product_line_id: '9000000b-0000-0000-0000-000000000002',
      manufacturer_id: '9000000c-0000-0000-0000-000000000003',
    };
    const withIds = facts(CRACKERS, { product: { ...crackers.product, ...ids } });
    const lineOnly = facts(TWISTS, {
      name: 'Cheddar twists',
      text: TWISTS_LIST,
      product: { ...twists.product, product_line_id: ids.product_line_id },
    });
    const d = deps({}, [withIds, lineOnly]);
    const { status } = await send(
      batch({
        members: [shown(withIds), shown(lineOnly)],
        confirmed: statements(looked(withIds), looked(lineOnly)),
      }),
      d.all,
    );
    expect(status).toBe(200);
    expect(
      (d.spies.storeMembers.mock.calls[0]![0].members as { product: unknown }[]).map(
        (m) => m.product,
      ),
    ).toEqual([
      ids,
      { brand_id: null, product_line_id: ids.product_line_id, manufacturer_id: null },
    ]);
  });

  it('sends the brand rule’s exceptions as it read them', async () => {
    const stored = brand({ rule: { exceptions: [{ words: 'reserve' }, { barcode: B9 }] } });
    const d = deps({ loadBrandRule: async () => stored });
    const { status } = await send(
      batch({ members: [shown(crackers, {}, stored), shown(twists, {}, stored)] }),
      d.all,
    );
    expect(status).toBe(200);
    expect(d.spies.storeMembers.mock.calls[0]![0]).toMatchObject({
      exceptions_seen: [exceptionId(0), exceptionId(1)],
    });
  });

  it('leaves out a product whose key isn’t what the engine says now', async () => {
    const newRecipe = CATALOG.map((f) =>
      facts(f.barcode, { name: f.name, text: `${f.ingredients!.text} Paprika.` }),
    );
    for (const [changed, catalog] of [
      [{ loadRelease: async () => ({ ...RELEASE, version: 'another' }) }, CATALOG],
      [{ loadBrandRule: async () => brand({ evidence: { note: 'Also their FAQ.' } }) }, CATALOG],
      [{ loadBrandRule: async () => brand({ evidence: { date: '2026-10-21' } }) }, CATALOG],
      [{}, newRecipe],
    ] as [Partial<Deps>, ProductFacts[]][]) {
      const d = deps(changed, catalog);
      const { status, body } = await send(batch(), d.all);
      expect(status).toBe(200);
      expect(body!.products).toEqual([
        { barcode: CRACKERS, outcome: 'changed' },
        { barcode: TWISTS, outcome: 'changed' },
      ]);
      // Nothing stored, and the drafts of both from an earlier try dropped.
      expect(d.spies.storeMembers).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ members: [], dropped: [CRACKERS, TWISTS] }),
      );
    }
  });

  it('says what the engine refuses about a product the owner saw as it is', async () => {
    // The evidence is dated after today: a problem, but not one in what the owner saw.
    const d = deps({ now: () => new Date('2026-10-01T12:00:00Z') });
    const { status, body } = await send(batch(), d.all);
    expect(status).toBe(200);
    expect(body!.products).toEqual(
      [CRACKERS, TWISTS].map((barcode) => ({
        barcode,
        outcome: 'refused',
        problems: ['The evidence’s date is in the future.'],
      })),
    );
    expect(d.spies.storeMembers).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ members: [], left_out: [], dropped: [CRACKERS, TWISTS] }),
    );
  });

  it('finds a product’s own rule for the spot even when its list has lost the ingredient', async () => {
    const rule = (id: string, barcode: string, comesFrom: string[]): SourceRule => ({
      id,
      scope: 'product',
      scopeId: barcode,
      market: 'US',
      ingredient: 'enzymes',
      within: 'cheese',
      comesFrom,
      verifiedLabels: [{ product: barcode, fingerprint: PRINT }],
      evidence: { kind: 'manufacturer_statement', date: '2026-01-01' },
    });
    const member = rule(MEMBER_1, CRACKERS, ['fermentation_additive']);
    const hand = rule(HAND_RULE, TWISTS, ['slaughter']);
    // Both recipes changed: neither list has enzymes, or a cheese, any more.
    const catalog = [facts(CRACKERS, { text: NO_CHEESE }), facts(TWISTS, { text: NO_CHEESE })];
    expect(read(catalog[0]!).ingredients).not.toContain('enzymes');
    const d = deps(
      {
        loadRules: async (ingredients) => (ingredients.includes('enzymes') ? [member, hand] : []),
        loadMembers: async () => [{ id: MEMBER_1, barcode: CRACKERS }],
      },
      catalog,
    );
    const { status, body } = await send(
      batch({ members: catalog.map((f) => ({ barcode: f.barcode, key: '0000000000000000' })) }),
      d.all,
    );
    expect(status).toBe(200);
    expect(body!.products).toEqual([
      { barcode: CRACKERS, outcome: 'member', rule_id: MEMBER_1 },
      { barcode: TWISTS, outcome: 'has_rule', rule_id: HAND_RULE },
    ]);
    // The brand rule's own ingredient is loaded with the lists', though no list has it.
    const ingredients = [...read(catalog[0]!).ingredients, 'enzymes'].sort();
    expect(d.spies.rulesState).toHaveBeenCalledWith(ingredients);
    expect(d.spies.storeMembers.mock.calls[0]![0]).toMatchObject({
      checked: { ingredients },
      members: [],
      dropped: [CRACKERS, TWISTS],
    });
  });

  it('says which products another rule covers, or the brand rule already does', async () => {
    const rule = (id: string, barcode: string, comesFrom: string[]): SourceRule => ({
      id,
      scope: 'product',
      scopeId: barcode,
      market: 'US',
      ingredient: 'enzymes',
      within: 'cheese',
      comesFrom,
      verifiedLabels: [{ product: barcode, fingerprint: PRINT }],
      evidence: { kind: 'manufacturer_statement', date: '2026-01-01' },
    });
    const hand = rule(HAND_RULE, TWISTS, ['slaughter']);
    const member = rule(MEMBER_1, B3, ['fermentation_additive']);
    const catalog = [...CATALOG, facts(B3)];
    const d = deps(
      {
        loadRules: async () => [hand, member],
        loadMembers: async () => [{ id: MEMBER_1, barcode: B3 }],
      },
      catalog,
    );
    const context = { rules: [hand, member], members: new Set([MEMBER_1]) };
    const { status, body } = await send(
      batch({
        members: catalog.map((f) => shown(f, context)),
        confirmed: statements(looked(crackers, context)),
      }),
      d.all,
    );
    expect(status).toBe(200);
    expect(body!.products).toEqual([
      { barcode: CRACKERS, outcome: 'stored', rule_id: 'stored-1' },
      { barcode: TWISTS, outcome: 'has_rule', rule_id: HAND_RULE },
      { barcode: B3, outcome: 'member', rule_id: MEMBER_1 },
    ]);
    expect(d.spies.storeMembers.mock.calls[0]![0].members).toEqual([
      expect.objectContaining({
        barcode: CRACKERS,
        details: logged(looked(crackers, context), true),
      }),
    ]);
  });

  it('logs the product’s own rules it met', async () => {
    const own: SourceRule = {
      id: HAND_RULE,
      scope: 'product',
      scopeId: CRACKERS,
      market: 'US',
      ingredient: 'whey',
      comesFrom: ['fermentation_additive'],
      verifiedLabels: [{ product: CRACKERS, fingerprint: PRINT }],
      evidence: { kind: 'manufacturer_statement', date: '2026-01-01' },
    };
    const d = deps({ loadRules: async () => [own] });
    const context = { rules: [own] };
    const { status } = await send(
      batch({
        members: [shown(crackers, context), shown(twists, context)],
        confirmed: statements(looked(crackers, context), looked(twists, context)),
      }),
      d.all,
    );
    expect(status).toBe(200);
    const [stored] = d.spies.storeMembers.mock.calls[0]![0].members as { details: unknown }[];
    expect(stored!.details).toEqual(logged(looked(crackers, context), true, [HAND_RULE]));
  });

  it('checks the active rules once a batch, however many products there are', async () => {
    // Checking a rule reads its evidence's date; nothing else about another product's rule does.
    let reads = 0;
    const elsewhere = Array.from({ length: 1000 }, (_, i): SourceRule => {
      const barcode = `0009999${String(i).padStart(7, '0')}`;
      return {
        id: `50000000-0000-0000-0000-${String(i).padStart(12, '0')}`,
        scope: 'product',
        scopeId: barcode,
        market: 'US',
        ingredient: 'enzymes',
        within: 'cheese',
        comesFrom: ['fermentation_additive'],
        verifiedLabels: [{ product: barcode, fingerprint: PRINT }],
        evidence: {
          kind: 'manufacturer_statement',
          get date() {
            reads++;
            return '2026-10-20';
          },
        },
      };
    });
    const readsFor = async (products: ProductFacts[]) => {
      const d = deps({ loadRules: async () => elsewhere });
      reads = 0;
      const { status } = await send(batch({ members: products.map((f) => shown(f)) }), d.all);
      expect(status).toBe(200);
      // Each as it's judged without the others' rules.
      expect(d.spies.storeMembers.mock.calls[0]![0].members).toEqual(
        products.map((f) =>
          expect.objectContaining({ key: shown(f).key, details: logged(looked(f), true) }),
        ),
      );
      return reads;
    };
    const one = await readsFor([crackers]);
    expect(one).toBeGreaterThanOrEqual(elsewhere.length);
    expect(await readsFor([crackers, twists])).toBe(one);
  });

  it('refuses the products of an ingredient with an active rule that isn’t valid', async () => {
    const broken: SourceRule = {
      id: HAND_RULE,
      scope: 'product',
      scopeId: B9,
      market: 'US',
      ingredient: 'enzymes',
      comesFrom: ['no_such_source'],
      verifiedLabels: [{ product: B9, fingerprint: PRINT }],
      evidence: { kind: 'manufacturer_statement', date: '2026-01-01' },
    };
    const d = deps({ loadRules: async () => [broken] });
    const context = { rules: [broken] };
    const { status, body } = await send(
      batch({ members: [shown(crackers, context), shown(twists, context)] }),
      d.all,
    );
    expect(status).toBe(200);
    expect(body!.products).toEqual(
      [CRACKERS, TWISTS].map((barcode) => ({
        barcode,
        outcome: 'refused',
        problems: [
          `The rules don’t fit together: rule ${HAND_RULE}: unknown category "no_such_source".`,
        ],
      })),
    );
  });

  it('stores nothing until the owner confirms what each rule says', async () => {
    const d = deps();
    for (const confirmed of [[], statements(looked(crackers)), ['The enzymes come from plants.']]) {
      const { status, body } = await send(batch({ confirmed }), d.all);
      expect(status).toBe(422);
      expect(body).toMatchObject({
        error: 'not_confirmed',
        message: /Confirm what each rule says/,
      });
    }
    expectNothingStored(d);
  });

  it('stores nothing that could make a verdict less strict until the evidence is opened', async () => {
    const d = deps();
    for (const opened of [false, 'yes', undefined]) {
      const { status, body } = await send(batch({ opened }), d.all);
      expect(status).toBe(422);
      expect(body).toMatchObject({ error: 'not_confirmed', message: /Open the evidence/ });
    }
    expectNothingStored(d);
  });

  it('needs no opened evidence for a stricter rule', async () => {
    const stricter = brand({ rule: { comesFrom: ['slaughter'] } });
    const d = deps({ loadBrandRule: async () => stricter });
    const ready = looked(crackers, {}, stricter);
    expect(ready.state === 'ready' && ready.check.needsConfirmedEvidence).toBe(false);
    const { status } = await send(
      batch({
        members: [shown(crackers, {}, stricter)],
        confirmed: statements(ready),
        opened: false,
      }),
      d.all,
    );
    expect(status).toBe(200);
    expect(d.spies.storeMembers.mock.calls[0]![0].members).toEqual([
      expect.objectContaining({ details: logged(ready, false) }),
    ]);
  });

  it('keeps out the products the owner didn’t tick', async () => {
    const d = deps();
    const { status, body } = await send(
      batch({ members: [shown(crackers)], left_out: [TWISTS, B3] }),
      d.all,
    );
    expect(status).toBe(200);
    expect(body).toMatchObject({ left_out: 2 });
    expect(d.spies.loadBrandProducts).toHaveBeenCalledExactlyOnceWith([CRACKERS], true);
    expect(d.spies.storeMembers.mock.calls[0]![0]).toMatchObject({
      members: [{ barcode: CRACKERS }],
      left_out: [TWISTS, B3],
    });
  });

  it('keeps them out when it stores none', async () => {
    const d = deps();
    const { status, body } = await send(batch({ members: [], left_out: [TWISTS] }), d.all);
    expect(status).toBe(200);
    expect(body).toEqual({ products: [], left_out: 1 });
    expect(d.spies.loadBrandProducts).not.toHaveBeenCalled();
    // Only the brand rule's own ingredient: there are no lists.
    expect(d.spies.loadRules).toHaveBeenCalledExactlyOnceWith(['enzymes']);
    expect(d.spies.storeMembers).toHaveBeenCalledExactlyOnceWith({
      reviewer: OWNER,
      brand_rule: BRAND_RULE,
      checked: {
        format: RELEASE_FORMAT,
        release: RELEASE.version,
        ingredients: ['enzymes'],
        rules_state: 'state-1',
      },
      members: [],
      exceptions_seen: [],
      left_out: [TWISTS],
      dropped: [],
    });
  });

  it('drops the old drafts of a batch with no product ready', async () => {
    const d = deps({}, [facts(CRACKERS, { brand_name: 'Other Brand' })]);
    const { status, body } = await send(
      batch({ members: [shown(crackers), { barcode: B9, key: '0000000000000000' }] }),
      d.all,
    );
    expect(status).toBe(200);
    expect(body).toEqual({
      products: [
        { barcode: CRACKERS, outcome: 'not_taken_in', why: 'brand' },
        { barcode: B9, outcome: 'not_found' },
      ],
      left_out: 0,
    });
    expect(d.spies.storeMembers).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ members: [], left_out: [], dropped: [CRACKERS, B9] }),
    );
  });

  it('answers the database’s outcomes with the engine’s, each once', async () => {
    // The database answers only for the products it was sent to store.
    const d = deps({
      storeMembers: async () => ({
        ok: true,
        result: { products: [{ barcode: CRACKERS, outcome: 'again', rule_id: DRAFT_1 }] },
      }),
    });
    const { body } = await send(
      batch({ members: [shown(crackers), { barcode: B9, key: '0000000000000000' }] }),
      d.all,
    );
    expect(body!.products).toEqual([
      { barcode: CRACKERS, outcome: 'again', rule_id: DRAFT_1 },
      { barcode: B9, outcome: 'not_found' },
    ]);
  });

  it(`takes at most ${MAX_MEMBERS} products, each once`, async () => {
    const d = deps();
    const many = Array.from({ length: MAX_MEMBERS + 1 }, (_, i) => ({
      barcode: String(i).padStart(14, '0'),
      key: '0000000000000000',
    }));
    for (const body of [
      batch({ members: many }),
      batch({ members: [shown(crackers), shown(crackers)] }),
      batch({ members: [shown(crackers)], left_out: [CRACKERS] }),
      batch({ members: [], left_out: [TWISTS, TWISTS] }),
    ]) {
      expect((await send(body, d.all)).status).toBe(400);
    }
    expect(d.spies.loadBrandRule).not.toHaveBeenCalled();
    expectNothingStored(d);
  });

  it('refuses a request that isn’t whole', async () => {
    const d = deps();
    for (const overrides of [
      { brand_rule_id: 'x' },
      { brand_rule_id: undefined },
      { members: undefined },
      { members: 'all' },
      { members: [CRACKERS] },
      { members: [{ barcode: CRACKERS }] },
      { members: [{ barcode: '012345678905', key: 'k' }] },
      { members: [{ barcode: `${CRACKERS}&x=1`, key: 'k' }] },
      { members: [], left_out: [] },
      { left_out: null },
      { left_out: ['123'] },
      { left_out: Array.from({ length: 501 }, (_, i) => String(i).padStart(14, '1')) },
      { confirmed: undefined },
      { confirmed: 'all' },
    ]) {
      expect((await send(batch(overrides), d.all)).status, JSON.stringify(overrides)).toBe(400);
    }
    expect(d.spies.loadBrandRule).not.toHaveBeenCalled();
    expectNothingStored(d);
  });

  it('stores nothing for a brand rule that’s gone or retired', async () => {
    const gone = deps({ loadBrandRule: async () => null });
    expect((await send(batch(), gone.all)).status).toBe(404);
    const retired = deps({ loadBrandRule: async () => brand({ status: 'retired' }) });
    expect(await send(batch(), retired.all)).toEqual({
      status: 409,
      body: { error: 'changed', message: 'That brand rule has been retired.' },
    });
    for (const d of [gone, retired]) {
      expect(d.spies.loadBrandProducts).not.toHaveBeenCalled();
      expectNothingStored(d);
    }
  });

  it('stores a draft brand rule’s products too', async () => {
    const d = deps({ loadBrandRule: async () => brand({ status: 'draft' }) });
    expect((await send(batch(), d.all)).status).toBe(200);
    expect(d.spies.storeMembers).toHaveBeenCalledOnce();
  });

  it('passes on the database’s refusal', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const published =
      'The ingredient database was published again since you opened this. Look at it again.';
    expect(await refusedBy(batch(), 'storeMembers', 'PT409', published)).toEqual({
      status: 409,
      body: { error: 'changed', message: published },
    });
    const later = 'Products are left out as the brand rule is written.';
    expect(await refusedBy(batch(), 'storeMembers', '22023', later)).toEqual({
      status: 422,
      body: { error: 'cannot_approve', message: later },
    });
    expect((await refusedBy(batch(), 'storeMembers', 'P0002', 'Gone.')).status).toBe(404);
  });
});

describe('making the drafts active', () => {
  const DRAFTS = [
    { rule_id: DRAFT_1, barcode: CRACKERS, key: 'aaaaaaaaaaaaaaaa' },
    { rule_id: DRAFT_2, barcode: TWISTS, key: 'bbbbbbbbbbbbbbbb' },
  ];
  const activation = (overrides: Record<string, unknown> = {}) => ({
    action: 'activate_members',
    brand_rule_id: BRAND_RULE,
    request_id: REQUEST.toUpperCase(),
    drafts: draftsKey(DRAFTS),
    note: 'All of the crackers.',
    ...overrides,
  });
  const drafted = (overrides: Partial<Deps> = {}, catalog = CATALOG) => {
    const d = deps(overrides, catalog);
    d.spies.loadBrandRule.mockImplementation(async () => brand({ status: 'draft' }));
    d.spies.loadDrafts.mockImplementation(async () => DRAFTS);
    return d;
  };
  const done: DoneRequest = {
    action: 'write_brand_rule',
    submission_id: null,
    rule_id: null,
    rule_ids: [DRAFT_1],
  };

  it('makes exactly the drafts the owner confirmed active, as they confirmed them', async () => {
    const d = drafted();
    const { status, body } = await send(activation(), d.all);
    expect([status, body]).toEqual([200, { status: 'done' }]);
    expect(d.spies.loadBrandProducts).toHaveBeenCalledExactlyOnceWith([CRACKERS, TWISTS], false);
    expect(d.spies.activateMembers).toHaveBeenCalledExactlyOnceWith({
      reviewer: OWNER,
      brand_rule: BRAND_RULE,
      request_id: REQUEST,
      release_format: RELEASE_FORMAT,
      drafts: [
        { rule_id: DRAFT_1, key: 'aaaaaaaaaaaaaaaa' },
        { rule_id: DRAFT_2, key: 'bbbbbbbbbbbbbbbb' },
      ],
      not_taken_in: [],
      exceptions_seen: [],
      note: 'All of the crackers.',
      details: {},
    });
  });

  it('sends the brand rule’s exceptions as it read them', async () => {
    const d = drafted({
      loadBrandRule: async () =>
        brand({ status: 'draft', rule: { exceptions: [{ barcode: B9 }, { words: 'reserve' }] } }),
    });
    expect((await send(activation(), d.all)).status).toBe(200);
    expect(d.spies.activateMembers.mock.calls[0]![0]).toMatchObject({
      exceptions_seen: [exceptionId(0), exceptionId(1)],
      not_taken_in: [],
    });
  });

  it('whatever order the page put them in', async () => {
    const d = drafted();
    const reversed = draftsKey([...DRAFTS].reverse());
    expect((await send(activation({ drafts: reversed, note: null }), d.all)).status).toBe(200);
    expect(d.spies.activateMembers.mock.calls[0]![0]).toMatchObject({ note: null });
  });

  it('says which products the brand rule no longer takes in', async () => {
    const drafts = [...DRAFTS, { rule_id: DRAFT_3, barcode: B3, key: 'cccccccccccccccc' }];
    const d = drafted(
      {
        loadBrandRule: async () => brand({ rule: { exceptions: [{ words: 'reserve' }] } }),
        loadDrafts: async () => drafts,
      },
      // An import changed the crackers' brand, and the twists are a reserve.
      [
        facts(CRACKERS, { brand_name: 'Other Brand' }),
        facts(TWISTS, { name: 'Reserve cheddar twists' }),
      ],
    );
    expect((await send(activation({ drafts: draftsKey(drafts) }), d.all)).status).toBe(200);
    expect(d.spies.activateMembers.mock.calls[0]![0]).toMatchObject({
      drafts: drafts.map(({ rule_id, key }) => ({ rule_id, key })),
      not_taken_in: [
        { rule_id: DRAFT_1, why: 'brand' },
        { rule_id: DRAFT_2, why: 'exception' },
        { rule_id: DRAFT_3, why: 'not_found' },
      ],
      exceptions_seen: [exceptionId(0)],
    });
  });

  it('refuses drafts that aren’t the ones the owner confirmed', async () => {
    for (const shown of [
      draftsKey(DRAFTS.slice(0, 1)),
      draftsKey([DRAFTS[0]!, { ...DRAFTS[1]!, key: 'cccccccccccccccc' }]),
      draftsKey([DRAFTS[0]!, { ...DRAFTS[1]!, barcode: B3 }]),
      '',
    ]) {
      const d = drafted();
      const { status, body } = await send(activation({ drafts: shown }), d.all);
      expect(status).toBe(409);
      expect(body).toMatchObject({ error: 'changed', message: /Look again/ });
      // Asked again, in case another try of this request made them active just now.
      expect(d.spies.findDone).toHaveBeenCalledTimes(2);
      expect(d.spies.loadBrandProducts).not.toHaveBeenCalled();
      expectNothingStored(d);
    }
  });

  it('leaves one that another try made active just now to the database', async () => {
    const findDone = vi.fn<Deps['findDone']>(async () => done).mockResolvedValueOnce(null);
    const d = drafted({
      findDone,
      loadBrandRule: async () =>
        brand({ status: 'draft', rule: { exceptions: [{ barcode: B9 }] } }),
    });
    const { status } = await send(activation({ drafts: draftsKey(DRAFTS.slice(1)) }), d.all);
    expect(status).toBe(200);
    expect(d.spies.activateMembers).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        request_id: REQUEST,
        drafts: [],
        not_taken_in: [],
        exceptions_seen: [],
      }),
    );
  });

  it('leaves a request that’s done to the database, without reading anything', async () => {
    const d = drafted({ findDone: async () => done });
    expect((await send(activation(), d.all)).status).toBe(200);
    expect(d.spies.loadBrandRule).not.toHaveBeenCalled();
    expect(d.spies.loadDrafts).not.toHaveBeenCalled();
    expect(d.spies.activateMembers).toHaveBeenCalledExactlyOnceWith({
      reviewer: OWNER,
      brand_rule: BRAND_RULE,
      request_id: REQUEST,
      release_format: RELEASE_FORMAT,
      drafts: [],
      not_taken_in: [],
      exceptions_seen: [],
      note: 'All of the crackers.',
      details: {},
    });
  });

  it('makes nothing active for a brand rule that’s gone or retired', async () => {
    const gone = drafted({ loadBrandRule: async () => null });
    expect((await send(activation(), gone.all)).status).toBe(404);
    const retired = drafted({ loadBrandRule: async () => brand({ status: 'retired' }) });
    expect((await send(activation(), retired.all)).status).toBe(409);
    for (const d of [gone, retired]) {
      expect(d.spies.loadDrafts).not.toHaveBeenCalled();
      expectNothingStored(d);
    }
  });

  it('adds products to a brand rule in use the same way', async () => {
    const d = drafted({ loadBrandRule: async () => brand({ status: 'active' }) });
    expect((await send(activation(), d.all)).status).toBe(200);
    expect(d.spies.activateMembers).toHaveBeenCalledOnce();
  });

  it('refuses a request that isn’t whole', async () => {
    const d = drafted();
    for (const overrides of [
      { brand_rule_id: 'x' },
      { request_id: undefined },
      { request_id: 'x' },
      { drafts: undefined },
      { drafts: DRAFTS },
      { note: 1 },
      { note: 'x'.repeat(2001) },
    ]) {
      expect((await send(activation(overrides), d.all)).status, JSON.stringify(overrides)).toBe(
        400,
      );
    }
    expect(d.spies.findDone).not.toHaveBeenCalled();
    expectNothingStored(d);
  });

  it('passes on the database’s refusal', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const message =
      'A rule for some of them has changed since they were checked. Check them again.';
    const overrides = {
      loadBrandRule: async () => brand({ status: 'draft' }),
      loadDrafts: async () => DRAFTS,
    };
    expect(await refusedBy(activation(), 'activateMembers', 'PT409', message, overrides)).toEqual({
      status: 409,
      body: { error: 'changed', message },
    });
    const none = 'There are no products to make active.';
    expect(await refusedBy(activation(), 'activateMembers', '22023', none, overrides)).toEqual({
      status: 422,
      body: { error: 'cannot_approve', message: none },
    });
  });
});

describe('adding an exception', () => {
  const MEMBERS = [
    { id: MEMBER_1, barcode: CRACKERS },
    { id: MEMBER_2, barcode: TWISTS },
  ];
  const catalog = [facts(CRACKERS), facts(TWISTS, { name: 'Reserve cheddar twists' })];
  const exception = (overrides: Record<string, unknown> = {}) => ({
    action: 'add_exception',
    brand_rule_id: BRAND_RULE,
    request_id: REQUEST.toUpperCase(),
    exception: { words: 'Reserve', why: 'look_alike', note: 'Another recipe.' },
    retire: [MEMBER_2],
    note: 'Their reserve line uses animal rennet.',
    ...overrides,
  });
  const inUse = (overrides: Partial<Deps> = {}) => {
    const d = deps(overrides, catalog);
    d.spies.loadMembers.mockImplementation(async () => MEMBERS);
    return d;
  };
  const done: DoneRequest = {
    action: 'add_exception',
    submission_id: null,
    rule_id: null,
    rule_ids: [MEMBER_2],
  };

  it('retires the members it names, by words in their names', async () => {
    const d = inUse();
    const { status, body } = await send(exception(), d.all);
    expect([status, body]).toEqual([200, { status: 'done' }]);
    expect(d.spies.loadBrandProducts).toHaveBeenCalledExactlyOnceWith([CRACKERS, TWISTS], false);
    expect(d.spies.addException).toHaveBeenCalledExactlyOnceWith({
      reviewer: OWNER,
      brand_rule: BRAND_RULE,
      request_id: REQUEST,
      new_exception: { words: 'Reserve', why: 'look_alike', note: 'Another recipe.' },
      retire: [MEMBER_2],
      // Every active member, as admin-review saw them.
      members: [MEMBER_1, MEMBER_2],
      note: 'Their reserve line uses animal rennet.',
    });
  });

  it('or by its barcode', async () => {
    const d = inUse();
    const byBarcode = { barcode: CRACKERS, why: 'evidence', note: 'Made elsewhere.' };
    expect(
      (await send(exception({ exception: byBarcode, retire: [MEMBER_1], note: null }), d.all))
        .status,
    ).toBe(200);
    expect(d.spies.addException.mock.calls[0]![0]).toMatchObject({
      new_exception: byBarcode,
      retire: [MEMBER_1],
      members: [MEMBER_1, MEMBER_2],
      note: null,
    });
  });

  it('and none when it names none', async () => {
    const d = inUse();
    const organic = { words: 'organic', why: 'look_alike', note: 'Another recipe.' };
    expect((await send(exception({ exception: organic, retire: [] }), d.all)).status).toBe(200);
    expect(d.spies.addException.mock.calls[0]![0]).toMatchObject({
      retire: [],
      members: [MEMBER_1, MEMBER_2],
    });
  });

  it('takes the ids the page shows in any case, and sends them in lower case', async () => {
    const d = inUse();
    const retire = [MEMBER_2.toUpperCase(), MEMBER_2];
    expect((await send(exception({ retire }), d.all)).status).toBe(200);
    expect(d.spies.addException.mock.calls[0]![0]).toMatchObject({
      retire: [MEMBER_2, MEMBER_2],
    });
  });

  it('refuses when the members it retires aren’t the ones the page showed', async () => {
    for (const retire of [[], [MEMBER_1], [MEMBER_1, MEMBER_2], [HAND_RULE]]) {
      const d = inUse();
      const { status, body } = await send(exception({ retire }), d.all);
      expect(status).toBe(409);
      expect(body).toMatchObject({ error: 'changed', message: /Look at them again/ });
      expect(d.spies.findDone).toHaveBeenCalledTimes(2);
      expectNothingStored(d);
    }
  });

  it('leaves one that another try added just now to the database', async () => {
    const findDone = vi.fn<Deps['findDone']>(async () => done).mockResolvedValueOnce(null);
    const d = inUse({ findDone });
    expect((await send(exception({ retire: [] }), d.all)).status).toBe(200);
    expect(d.spies.addException).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ retire: [], members: [] }),
    );
  });

  it('leaves a request that’s done to the database, without reading anything', async () => {
    const d = inUse({ findDone: async () => done });
    expect((await send(exception(), d.all)).status).toBe(200);
    expect(d.spies.loadBrandRule).not.toHaveBeenCalled();
    expect(d.spies.loadMembers).not.toHaveBeenCalled();
    expect(d.spies.addException).toHaveBeenCalledExactlyOnceWith({
      reviewer: OWNER,
      brand_rule: BRAND_RULE,
      request_id: REQUEST,
      new_exception: { words: 'Reserve', why: 'look_alike', note: 'Another recipe.' },
      retire: [MEMBER_2],
      members: [],
      note: 'Their reserve line uses animal rennet.',
    });
  });

  it('adds none to a brand rule that isn’t in use', async () => {
    for (const [status, stored] of [
      [404, null],
      [409, brand({ status: 'draft' })],
      [409, brand({ status: 'retired' })],
    ] as const) {
      const d = inUse({ loadBrandRule: async () => stored });
      expect((await send(exception(), d.all)).status).toBe(status);
      expect(d.spies.loadMembers).not.toHaveBeenCalled();
      expectNothingStored(d);
    }
  });

  it('reads no products for a brand rule without members', async () => {
    const d = inUse({ loadMembers: async () => [] });
    expect((await send(exception({ retire: [] }), d.all)).status).toBe(200);
    expect(d.spies.loadBrandProducts).not.toHaveBeenCalled();
    expect(d.spies.addException.mock.calls[0]![0]).toMatchObject({ members: [] });
  });

  it('refuses a request that isn’t whole', async () => {
    const d = inUse();
    for (const overrides of [
      { brand_rule_id: 'x' },
      { request_id: undefined },
      { exception: undefined },
      { exception: { words: 'Reserve', barcode: CRACKERS, why: 'look_alike', note: 'Both.' } },
      { exception: { barcode: '123', why: 'evidence', note: 'Short.' } },
      { exception: { words: 'Reserve', why: 'look_alike' } },
      { retire: undefined },
      { retire: [CRACKERS] },
      { note: 1 },
    ]) {
      expect((await send(exception(overrides), d.all)).status, JSON.stringify(overrides)).toBe(400);
    }
    expect(d.spies.findDone).not.toHaveBeenCalled();
    expectNothingStored(d);
  });

  it('passes on the database’s refusal', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const message = 'That product is one of its members, so it’s retired too.';
    const byBarcode = { barcode: CRACKERS, why: 'evidence', note: 'Made elsewhere.' };
    expect(
      await refusedBy(
        exception({ exception: byBarcode, retire: [] }),
        'addException',
        '22023',
        message,
      ),
    ).toEqual({ status: 422, body: { error: 'cannot_approve', message } });
    const changed = 'Its products have changed since you looked. Look at them again.';
    expect(await refusedBy(exception({ retire: [] }), 'addException', 'PT409', changed)).toEqual({
      status: 409,
      body: { error: 'changed', message: changed },
    });
  });
});

describe('checking a member again', () => {
  const member: SourceRule = {
    id: MEMBER_1,
    scope: 'product',
    scopeId: CRACKERS,
    market: 'US',
    ingredient: 'enzymes',
    within: 'cheese',
    comesFrom: ['fermentation_additive'],
    verifiedLabels: [{ product: CRACKERS, fingerprint: 'v2:old' }],
    evidence: { kind: 'manufacturer_statement', date: '2026-10-20' },
  };
  const crackers = facts(CRACKERS);
  /** What the page has the engine work out for the member, with the brand rule's evidence. */
  const rechecked = (product = crackers, release = RELEASE.version, stored = brand()) =>
    recheckMember(stored.rule, stored.evidence, member, read(product), {
      rules: [member],
      kb: knowledgeBase,
      release,
      today: TODAY,
    });
  const ready = rechecked();
  const recheck = (overrides: Record<string, unknown> = {}) => ({
    action: 'recheck_member',
    rule_id: MEMBER_1,
    request_id: REQUEST.toUpperCase(),
    confirmed: statements(ready),
    opened: true,
    key: 'key' in ready ? ready.key : '',
    note: 'A new recipe.',
    ...overrides,
  });
  const memberDeps = (overrides: Partial<Deps> = {}, catalog = [crackers]) => {
    const d = deps(overrides, catalog);
    d.spies.loadMembership.mockImplementation(async () => BRAND_RULE);
    d.spies.loadRule.mockImplementation(async () => member);
    d.spies.loadRules.mockImplementation(async () => [member]);
    return d;
  };

  it('checks it against its list now, with the brand rule’s evidence', async () => {
    expect(ready.state).toBe('ready');
    const d = memberDeps();
    const { status, body } = await send(recheck(), d.all);
    expect([status, body]).toEqual([200, { status: 'done' }]);
    expect(d.spies.loadMembership).toHaveBeenCalledWith(MEMBER_1);
    expect(d.spies.loadBrandRule).toHaveBeenCalledWith(BRAND_RULE);
    expect(d.spies.loadBrandProducts).toHaveBeenCalledExactlyOnceWith([CRACKERS], true);
    const { ingredients } = read(crackers);
    expect(d.spies.recheckMember).toHaveBeenCalledExactlyOnceWith({
      reviewer: OWNER,
      rule: MEMBER_1,
      request_id: REQUEST,
      checked: {
        fingerprint: PRINT,
        format: RELEASE_FORMAT,
        release: RELEASE.version,
        ingredients,
        rules_state: 'state-1',
      },
      note: 'A new recipe.',
      details: logged(ready, true, [MEMBER_1]),
    });
    expect(d.spies.rulesState).toHaveBeenCalledWith(ingredients);
    expect(d.spies.rulesState.mock.invocationCallOrder[0]!).toBeLessThan(
      d.spies.loadRules.mock.invocationCallOrder[0]!,
    );
    expect(d.spies.recheckRule).not.toHaveBeenCalled();
  });

  it('refuses a rule that isn’t one of a brand rule’s products', async () => {
    const d = memberDeps({ loadMembership: async () => null });
    const { status, body } = await send(recheck(), d.all);
    expect(status).toBe(422);
    expect(body).toMatchObject({ error: 'cannot_approve', message: /isn’t in a brand rule/ });
    expect(d.spies.loadRule).not.toHaveBeenCalled();
    expectNothingStored(d);
  });

  it('refuses a rule that isn’t active, or whose brand rule isn’t in use', async () => {
    const gone = memberDeps({ loadRule: async () => null });
    expect((await send(recheck(), gone.all)).status).toBe(404);
    for (const stored of [null, brand({ status: 'draft' }), brand({ status: 'retired' })]) {
      const d = memberDeps({ loadBrandRule: async () => stored });
      expect((await send(recheck(), d.all)).status).toBe(409);
      expect(d.spies.loadBrandProducts).not.toHaveBeenCalled();
      expectNothingStored(d);
    }
    expectNothingStored(gone);
  });

  it('refuses when something has changed since the owner looked', async () => {
    const older = rechecked(crackers, 'older');
    for (const key of ['key' in older ? older.key : '', 'x']) {
      const d = memberDeps();
      expect(await send(recheck({ key }), d.all)).toMatchObject({
        status: 409,
        body: { error: 'changed' },
      });
      expectNothingStored(d);
    }
  });

  it('refuses a product the brand rule doesn’t take in now', async () => {
    const d = memberDeps({}, [facts(CRACKERS, { brand_name: 'Other Brand' })]);
    const { status, body } = await send(recheck(), d.all);
    expect(status).toBe(422);
    expect(body).toMatchObject({ message: /doesn’t take this product in now/ });
    expectNothingStored(d);
  });

  it('has nothing to check without a list', async () => {
    for (const catalog of [[facts(CRACKERS, { text: null })], []]) {
      const d = memberDeps({}, catalog);
      const { status, body } = await send(recheck(), d.all);
      expect(status).toBe(422);
      expect(body).toMatchObject({ message: /ingredient list/ });
      expectNothingStored(d);
    }
  });

  it('refuses what the engine says can’t be, once the owner has seen it', async () => {
    const animal = facts(CRACKERS, { text: ANIMAL });
    const refused = rechecked(animal);
    expect(refused.state).toBe('refused');
    const d = memberDeps({}, [animal]);
    const { status, body } = await send(
      recheck({ key: 'key' in refused ? refused.key : '', confirmed: statements(refused) }),
      d.all,
    );
    expect(status).toBe(422);
    expect(body).toMatchObject({ error: 'cannot_approve', message: /label’s own words/ });
    expectNothingStored(d);
  });

  it('refuses a rule whose statement wasn’t confirmed, or evidence that wasn’t opened', async () => {
    const d = memberDeps();
    for (const overrides of [{ confirmed: [] }, { confirmed: ['Yes.'] }, { opened: false }]) {
      const { status, body } = await send(recheck(overrides), d.all);
      expect(status).toBe(422);
      expect(body).toMatchObject({ error: 'not_confirmed' });
    }
    expectNothingStored(d);
  });

  it('leaves a request that’s done to the database, without judging again', async () => {
    const done: DoneRequest = {
      action: 'recheck_member',
      submission_id: null,
      rule_id: MEMBER_1,
      rule_ids: [],
    };
    const d = memberDeps({ findDone: async () => done });
    expect((await send(recheck(), d.all)).status).toBe(200);
    expect(d.spies.loadMembership).not.toHaveBeenCalled();
    expect(d.spies.recheckMember).toHaveBeenCalledExactlyOnceWith({
      reviewer: OWNER,
      rule: MEMBER_1,
      request_id: REQUEST,
      checked: {},
      note: 'A new recipe.',
      details: {},
    });
    const other = memberDeps({ findDone: async () => ({ ...done, action: 'recheck_rule' }) });
    expect(await send(recheck(), other.all)).toMatchObject({
      status: 400,
      body: { message: 'That request was for something else.' },
    });
    expectNothingStored(other);
  });

  it('refuses a request that isn’t whole', async () => {
    const d = memberDeps();
    for (const overrides of [
      { rule_id: 'x' },
      { request_id: undefined },
      { key: undefined },
      { confirmed: 'all' },
      { note: 'x'.repeat(2001) },
    ]) {
      expect((await send(recheck(overrides), d.all)).status, JSON.stringify(overrides)).toBe(400);
    }
    expect(d.spies.findDone).not.toHaveBeenCalled();
    expectNothingStored(d);
  });

  it('passes on the database’s refusal', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const message = 'The rule is already checked against this list.';
    expect(
      await refusedBy(recheck(), 'recheckMember', '22023', message, {
        loadMembership: async () => BRAND_RULE,
        loadRule: async () => member,
        loadRules: async () => [member],
      }),
    ).toEqual({ status: 422, body: { error: 'cannot_approve', message } });
  });
});

describe('checking a rule again as a product’s rule', () => {
  it('refuses one of a brand rule’s products before judging it', async () => {
    const d = deps();
    d.spies.loadMembership.mockImplementation(async () => BRAND_RULE);
    const { status, body } = await send(
      {
        action: 'recheck_rule',
        rule_id: MEMBER_1,
        barcode: CRACKERS,
        request_id: REQUEST,
        evidence: {
          kind: 'manufacturer_statement',
          date: '2026-10-20',
          own: { link: '', note: 'They wrote again.' },
        },
        confirmed: [],
        opened: true,
        key: 'x',
        note: null,
      },
      d.all,
    );
    expect(status).toBe(422);
    expect(body).toMatchObject({
      error: 'cannot_approve',
      message: expect.stringMatching(/Check it again from that brand rule/),
    });
    expect(d.spies.loadMembership).toHaveBeenCalledWith(MEMBER_1);
    expect(d.spies.loadRule).not.toHaveBeenCalled();
    expect(d.spies.loadProduct).not.toHaveBeenCalled();
    expect(d.spies.loadRelease).not.toHaveBeenCalled();
    expectNothingStored(d);
  });
});
