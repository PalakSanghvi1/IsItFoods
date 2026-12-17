import { describe, expect, it } from 'vitest';
import { buildRelease, knowledgeBase as kb, type SourceRule } from '@isitfoods/engine';
import type {
  LabelChanges,
  LabelListChange,
  ListRow,
  QueueItem,
  ReviewedWord,
  RuleRow,
} from '../api/types.ts';
import { settingsProblem } from '../env.ts';
import { diffWords } from './diff.ts';
import { dayMonthYear, longAge, modelName, shortAge, shownLink, todayUtc } from './format.ts';
import { labelChangesCount, listChanges, overdueNote } from './label-changes.ts';
import { nextRelease, publication, publicationNote, whatChanged } from './publication.ts';
import { BRAND } from './brand-fixtures.ts';
import { brandCardKey, cardsFor, directionPill, productTitle, suggestionTitle } from './queue.ts';
import { sourceRule } from './review.ts';
import { productsWith, unknownIngredients } from './unrecognized.ts';

const item = (overrides: Partial<QueueItem>): QueueItem => ({
  id: 'one',
  status: 'pending',
  created_at: '2026-11-24T10:00:00Z',
  updated_at: '2026-11-24T10:00:00Z',
  barcode: '00012345678905',
  product: { name: 'Crackers', brand: '[Brand]' },
  ingredient_id: 'whey',
  comes_from: ['fermentation_additive'],
  direction: 'safer',
  ...overrides,
});

const list = (overrides: Partial<ListRow>): ListRow => ({
  from: 'label_photo',
  barcode: '00012345678905',
  product: { name: 'Crackers', brand: '[Brand]' },
  text: 'Wheat flour, zorblin, salt.',
  date: '2026-11-20',
  ...overrides,
});

const word = (overrides: Partial<ReviewedWord>): ReviewedWord => ({
  id: 'review',
  word_key: 'zorblin',
  word: 'Zorblin',
  note: null,
  reviewed_at: '2026-11-25T04:00:00Z',
  ...overrides,
});

describe('the queue', () => {
  const queue = [
    item({ id: 'safer' }),
    item({ id: 'stricter', direction: 'stricter' }),
    item({ id: 'mixed', direction: 'mixed', status: 'needs_info' }),
    item({ id: 'else', direction: null, ingredient_id: null }),
    item({ id: 'old', status: 'rejected' }),
    item({ id: 'closed', status: 'done' }),
  ];
  const unknown = unknownIngredients([list({})], kb);
  const keys = (...args: [Parameters<typeof cardsFor>[0], boolean]) =>
    cardsFor(...args, queue, unknown).map((c) => c.key);

  it('filters as the mockup does, with what’s decided apart', () => {
    expect(keys('all', false)).toEqual(['safer', 'stricter', 'mixed', 'else', 'new-zorblin']);
    expect(keys('safer', false)).toEqual(['safer', 'mixed']);
    expect(keys('stricter', false)).toEqual(['stricter', 'mixed']);
    expect(keys('new', false)).toEqual(['new-zorblin']);
    expect(keys('all', true)).toEqual(['old', 'closed']);
    expect(keys('new', true)).toEqual([]);
  });

  it('has a card for each brand rule with products to look at, after the suggestions', () => {
    const news = { products: [], ready: 2, members: [], putAway: 0 };
    const shown = (filter: Parameters<typeof cardsFor>[0], decided: boolean) =>
      cardsFor(filter, decided, queue, unknown, [{ brand: BRAND, news }]).map((c) => c.key);
    expect(shown('all', false)).toEqual([
      'safer',
      'stricter',
      'mixed',
      'else',
      brandCardKey(BRAND.id),
      'new-zorblin',
    ]);
    expect(shown('brands', false)).toEqual(['brand-brand-1']);
    expect(shown('safer', false)).toEqual(['safer', 'mixed']);
    expect(shown('new', false)).toEqual(['new-zorblin']);
    expect(shown('all', true)).toEqual(['old', 'closed']);
    expect(shown('brands', true)).toEqual([]);
  });

  it('keeps a word the owner has reviewed with what’s decided', () => {
    const reviewed = unknownIngredients([list({ text: 'Zorblin, quixel, salt.' })], kb, [
      word({ note: 'A misread.' }),
      // Not on any list now.
      word({ id: 'gone', word_key: 'gone' }),
    ]);
    const shown = (filter: Parameters<typeof cardsFor>[0], decided: boolean) =>
      cardsFor(filter, decided, queue, reviewed).map((c) => c.key);
    expect(shown('new', false)).toEqual(['new-quixel']);
    expect(shown('new', true)).toEqual(['new-zorblin']);
    expect(shown('all', true)).toEqual(['old', 'closed', 'new-zorblin']);
    expect(shown('safer', true)).toEqual(['old', 'closed']);
  });

  it('says what each is about, and what it would do', () => {
    expect(suggestionTitle(queue[0]!, kb)).toBe('Whey');
    expect(suggestionTitle(queue[3]!, kb)).toBe('Something else');
    expect(directionPill('safer')).toEqual({ label: 'Makes it safer', tone: 'safer' });
    expect(directionPill('stricter')).toEqual({ label: 'Makes it stricter', tone: 'stricter' });
    expect(directionPill(null).label).toBe('Something else');
    expect(productTitle({ name: 'Crackers', brand: '[Brand]' }, 'x')).toBe('[Brand] · Crackers');
    expect(productTitle({ name: '[BRAND] Crackers', brand: '[Brand]' }, 'x')).toBe(
      '[BRAND] Crackers',
    );
    expect(productTitle({ name: null, brand: null }, '00012345678905')).toBe('00012345678905');
    expect(productTitle(null, null)).toBe('No product');
  });
});

describe('unknownIngredients', () => {
  it('finds whole ingredients and leftover words, once for each list', () => {
    const found = unknownIngredients(
      [
        list({ text: 'Zorblin, salt, ZORBLIN.' }),
        list({ barcode: '00098765432109', text: 'Zorblin, zorblin salt.', date: '2026-11-22' }),
      ],
      kb,
    );
    expect(found[0]).toMatchObject({ key: 'zorblin', kind: 'whole' });
    expect(found[0]!.foundIn.map((f) => f.date)).toEqual(['2026-11-22', '2026-11-20']);
    expect(productsWith(found[0]!)).toBe(2);
  });

  it('says which the owner has reviewed, however they’re printed, and lists them still', () => {
    const lists = [list({ text: 'ZORBLIN, salt.' }), list({ text: 'Zorblin, quixel.' })];
    const found = unknownIngredients(lists, kb, [word({})]);
    expect(found.map((u) => [u.key, u.review?.id ?? null])).toEqual([
      ['quixel', null],
      ['zorblin', 'review'],
    ]);
    expect(found.map((u) => u.foundIn)).toEqual(
      unknownIngredients(lists, kb).map((u) => u.foundIn),
    );
  });

  it('finds those inside other ingredients, and not what’s settled by what’s in it', () => {
    const keys = (text: string) => unknownIngredients([list({ text })], kb).map((u) => u.key);
    expect(keys('Cheese (milk, zorblin, salt).')).toEqual(['zorblin']);
    expect(keys('Zorblin mix (salt, sugar).')).toEqual([]);
    expect(keys('Wheat flour, salt.')).toEqual([]);
    expect(keys('')).toEqual([]);
  });
});

describe('publication', () => {
  const row = (id: string, overrides: Partial<RuleRow> = {}): RuleRow => ({
    id,
    scope: 'product',
    scope_id: '00012345678905',
    market: 'US',
    product: null,
    ingredient_id: 'whey',
    within_ingredient_id: null,
    comes_from: ['fermentation_additive'],
    evidence_kind: 'manufacturer_statement',
    evidence_date: '2026-10-20',
    status: 'active',
    verified_at: null,
    created_at: '',
    updated_at: '',
    submission_id: null,
    labels: [
      {
        barcode: '00012345678905',
        fingerprint: 'v2:a',
        checked_at: '',
        current_fingerprint: 'v2:a',
      },
    ],
    evidence: null,
    ...overrides,
  });

  it('is nothing when phones have every rule as it is', () => {
    // The release's own key order doesn't matter.
    const released = JSON.parse(
      JSON.stringify(Object.fromEntries(Object.entries(sourceRule(row('a'))).reverse())),
    ) as SourceRule;
    const result = publication([row('a'), row('b', { status: 'retired' })], [released]);
    expect(result).toEqual({ toAdd: [], toChange: [], toRemove: [] });
    expect(publicationNote(result)).toBeNull();
  });

  it('finds rules approved, checked again and retired since', () => {
    const result = publication(
      [
        row('new'),
        row('again', { labels: [{ ...row('x').labels[0]!, fingerprint: 'v2:b' }] }),
        row('gone', { status: 'retired' }),
      ],
      [sourceRule(row('again')), sourceRule(row('gone'))],
    );
    expect(result).toEqual({ toAdd: ['new'], toChange: ['again'], toRemove: ['gone'] });
    expect(publicationNote(result)).toBe(
      'Phones don’t have your latest decisions yet: 2 rules to publish and 1 rule to take away.',
    );
  });

  it('says how a rule is different from the one phones have', () => {
    const a = row('a');
    const released = sourceRule(a);
    expect(whatChanged(a, released, kb)).toEqual([]);
    const again = row('a', {
      labels: [{ ...a.labels[0]!, fingerprint: 'v2:b' }],
      evidence_date: '2026-11-21',
    });
    expect(whatChanged(again, released, kb)).toEqual([
      'It’s checked against another list than on phones.',
      'Its evidence is from Nov 21, 2026. On phones it’s from Oct 20, 2026.',
    ]);
    expect(whatChanged(row('a', { evidence_kind: 'certification' }), released, kb)).toEqual([
      'Its evidence is of another kind than on phones.',
    ]);
    expect(whatChanged(row('a', { scope_id: 'x' }), released, kb)).toEqual([
      'It’s for something else than on phones.',
    ]);
    expect(whatChanged(a, { ...released, comesFrom: ['dairy'] }, kb)).toEqual([
      'On phones it comes from milk & dairy.',
    ]);
    const both = { comes_from: ['slaughter', 'fermentation_additive'] };
    const mix = row('a', { ...both, uses_all: true });
    expect(whatChanged(mix, sourceRule(row('a', both)), kb)).toEqual([
      'On phones it comes from meat, fish & slaughter by-products; or purified additives made by fermentation.',
    ]);
    expect(whatChanged(row('a', both), sourceRule(mix), kb)).toEqual([
      expect.stringContaining('the maker uses all of these'),
    ]);
    expect(publication([mix], [sourceRule(row('a', both))]).toChange).toEqual(['a']);
    expect(publication([mix], [sourceRule(mix)]).toChange).toEqual([]);
    const brand = (barcodes: string[]) =>
      row('b', {
        scope: 'brand',
        scope_id: 'x',
        labels: barcodes.map((barcode) => ({ ...a.labels[0]!, barcode })),
      });
    expect(
      whatChanged(
        brand(['00012345678905', '00096385074000']),
        sourceRule(brand(['00012345678905', '00044000083779'])),
        kb,
      ),
    ).toEqual([
      'It’s checked against the list of 0 96385 07400 0 now too.',
      'It isn’t checked against the list of 0 44000 08377 9 any more.',
    ]);
  });

  it('works out the release that publishing would send, as the function does', () => {
    const release = buildRelease(kb, []);
    const a = row('a');
    const labels = [
      { ...a.labels[0]!, barcode: '00098765432109' },
      { ...a.labels[0]!, barcode: '00012345678905' },
    ];
    const b = row('b', { scope_id: '00098765432109', labels: [labels[0]!] });
    const brand = row('c', { scope: 'brand', scope_id: 'x', labels });
    const next = nextRelease([brand, b, a, row('d', { status: 'retired' })], release);
    expect(next).toEqual({
      version: buildRelease(kb, [a, b, brand].map(sourceRule)).version,
      problems: [],
    });
    expect(nextRelease([], release).version).toBe(release.version);
    expect(nextRelease([row('a', { ingredient_id: 'zorblin' })], release).problems[0]).toContain(
      'zorblin',
    );
  });
});

describe('diffWords', () => {
  const said = (before: string, after: string) =>
    diffWords(before, after).map((p) =>
      p.only === null ? p.text : `${p.only === 'before' ? '-' : '+'}[${p.text}]`,
    );

  it('marks what only one list has', () => {
    expect(said('Salt, sugar, whey.', 'Salt, honey, whey.')).toEqual([
      'Salt, ',
      '-[sugar]',
      '+[honey]',
      ', whey.',
    ]);
    expect(said('Salt.', 'Salt.')).toEqual(['Salt.']);
    expect(said('', 'Salt.')).toEqual(['+[Salt.]']);
  });

  it('loses nothing of either list', () => {
    const a = 'Enriched flour (wheat flour, niacin), whey, 2% salt; E471.';
    const b = 'Flour (wheat), whey (milk), salt 2%, gelatin.';
    const side = (only: 'before' | 'after') =>
      diffWords(a, b)
        .filter((p) => p.only === null || p.only === only)
        .map((p) => p.text.replace(/\s/g, ''))
        .join('');
    expect(side('before')).toBe(a.replace(/\s/g, ''));
    expect(side('after')).toBe(b.replace(/\s/g, ''));
  });
});

describe('format', () => {
  const at = new Date('2026-11-24T12:00:00Z');

  it('ages', () => {
    expect(shortAge('2026-11-24T11:59:50Z', at)).toBe('1m');
    expect(shortAge('2026-11-24T10:00:00Z', at)).toBe('2h');
    expect(shortAge('2026-11-21T10:00:00Z', at)).toBe('3d');
    expect(longAge('2026-11-24T11:00:00Z', at)).toBe('1 hour ago');
    expect(longAge('2026-11-22T11:00:00Z', at)).toBe('2 days ago');
  });

  it('dates and models', () => {
    expect(todayUtc(at)).toBe('2026-11-24');
    expect(dayMonthYear('2026-10-20')).toBe('Oct 20, 2026');
    expect(modelName('claude-haiku-5-5')).toBe('Claude Haiku 5.5');
  });

  it('opens only web links, and says where they really go', () => {
    expect(shownLink('https://example.com/faq?x=1')).toEqual({
      href: 'https://example.com/faq?x=1',
      host: 'example.com',
    });
    expect(shownLink('https://example.com@evil.test/')!.host).toBe('evil.test');
    expect(shownLink('javascript:alert(1)')).toBeNull();
    expect(shownLink('data:text/html,x')).toBeNull();
    expect(shownLink('nonsense')).toBeNull();
  });
});

describe('settingsProblem', () => {
  const jwt = (role: string) => `x.${btoa(JSON.stringify({ role }))}.y`;

  it('takes the public settings', () => {
    expect(settingsProblem('https://abc.supabase.co', 'sb_publishable_x')).toBeNull();
    expect(settingsProblem('https://abc.supabase.co', jwt('anon'))).toBeNull();
    expect(settingsProblem('http://127.0.0.1:54321', 'sb_publishable_x')).toBeNull();
  });

  it('refuses any other key, without repeating it', () => {
    for (const key of [
      'sb_secret_abc',
      'sk-ant-abc',
      'a-password',
      jwt('service_role'),
      jwt('postgres'),
      'a.%%%.b',
    ]) {
      const problem = settingsProblem('https://abc.supabase.co', key);
      expect(problem).toMatch(/isn’t a publishable key/);
      expect(problem).not.toContain(key);
    }
  });

  it('refuses missing settings, or an address that isn’t one', () => {
    expect(settingsProblem(undefined, 'x')).toMatch(/Set EXPO_PUBLIC/);
    expect(settingsProblem('https://abc.supabase.co', '')).toMatch(/Set EXPO_PUBLIC/);
    expect(settingsProblem('http://abc.supabase.co', 'x')).toMatch(/isn’t an address/);
    expect(settingsProblem("https://abc.co 'unsafe-inline'", 'x')).toMatch(/isn’t an address/);
  });
});

describe('lists shoppers’ photos changed', () => {
  const change = (overrides: Partial<LabelListChange>): LabelListChange => ({
    id: 'one',
    barcode: '00012345678905',
    changed_at: '2026-11-25T10:00:00Z',
    seen_at: null,
    before: null,
    text: 'Wheat flour, salt, gelatin',
    fingerprint: 'v2:new',
    photos: [],
    lookup: { barcode: '00012345678905' } as LabelListChange['lookup'],
    rules: 0,
    ...overrides,
  });
  const changes = (more: Partial<LabelChanges>): LabelChanges => ({
    rechecks: [],
    photos: [],
    ...more,
  });

  it('counts those not seen yet with what else waits', () => {
    const these = changes({
      photos: [{} as LabelChanges['photos'][number]],
      list_changes: [change({}), change({ id: 'two', seen_at: '2026-11-25T11:00:00Z' })],
    });
    expect(labelChangesCount(these, [])).toBe(2);
    expect(listChanges(these).unseen.map((c) => c.id)).toEqual(['one']);
    expect(listChanges(these).seen.map((c) => c.id)).toEqual(['two']);
  });

  it('has none from a database without them', () => {
    expect(listChanges(changes({}))).toEqual({ unseen: [], seen: [] });
    expect(labelChangesCount(changes({}), [])).toBe(0);
    expect(overdueNote(changes({}))).toBeNull();
  });

  it('says when the clean-up has fallen behind', () => {
    expect(overdueNote(changes({ photos_overdue: 0 }))).toBeNull();
    expect(overdueNote(changes({ photos_overdue: 1 }))).toMatch(
      /^1 label photo is more than two days/,
    );
    expect(overdueNote(changes({ photos_overdue: 3 }))).toMatch(/^3 label photos are /);
  });
});
