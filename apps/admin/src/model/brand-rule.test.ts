import { describe, expect, it } from 'vitest';
import { buildRelease, knowledgeBase as kb } from '@isitfoods/engine';
import { memberProduct as theirs } from '../../../../supabase/functions/admin-review/brand-rules.ts';
import type { BrandName, RuleRow } from '../api/types.ts';
import { BRAND, CRACKERS, product, ruleRow, SALSA } from './brand-fixtures.ts';
import { makerChoices, nameChoices, withFound } from './brand-names.ts';
import {
  brandSpots,
  isMarked,
  judgeContext,
  judgeProduct,
  keptOut,
  marked,
  marksFromDrafts,
  memberProduct,
  notCovered,
  PAGE_SIZE,
  pageOf,
  printedName,
  readProducts,
  readyOnes,
  sentException,
  splitStatement,
  startFrom,
  stated,
  storedRule,
  withWords,
  type Typed,
} from './brand-rule.ts';

const TODAY = '2026-12-15';
const RELEASE = buildRelease(kb, []);

describe('a brand’s names and makers', () => {
  const row = (
    brand: string,
    maker: string | null,
    products: number,
    examples: string[] = [],
  ): BrandName => ({ brand, maker, products, examples });
  const rows = [
    row('[brand]', '[maker] inc', 324, ['Cheddar', 'Gouda', 'Swiss']),
    row('[brand] smokehouse', '[smokehouse] inc', 31, ['Jerky']),
    row('[brand]', null, 30, ['Butter']),
    row('[brand]', '[smokehouse] inc', 15, ['Teriyaki jerky']),
  ];

  it('counts each name’s products, whoever makes them, with some of each maker’s', () => {
    expect(nameChoices(rows)).toEqual([
      { text: '[brand]', products: 369, examples: ['Cheddar', 'Butter', 'Teriyaki jerky'] },
      { text: '[brand] smokehouse', products: 31, examples: ['Jerky'] },
    ]);
  });

  it('gives the makers of the ticked names only, and how many products name none', () => {
    expect(makerChoices(rows, new Set(['[brand]']))).toEqual({
      makers: [
        { text: '[maker] inc', products: 324, examples: ['Cheddar', 'Gouda', 'Swiss'] },
        { text: '[smokehouse] inc', products: 15, examples: ['Teriyaki jerky'] },
      ],
      unnamed: 30,
    });
    expect(makerChoices(rows, new Set())).toEqual({ makers: [], unnamed: 0 });
  });

  it('keeps what’s ticked when another spelling is searched', () => {
    const found = [row('[br and]', '[maker] inc', 4), row('[brand]', null, 31)];
    expect(withFound(rows, found, new Set(['[brand]']))).toEqual([...found, rows[0], rows[3]]);
  });
});

describe('what a brand rule says', () => {
  const typed: Typed = {
    name: ' [Brand] ',
    brandTexts: ['[brand]'],
    brandOwners: ['[maker] inc'],
    spot: { ingredient: 'enzymes', within: null },
    comesFrom: ['fermentation_additive'],
    usesAll: false,
    evidence: {
      kind: 'manufacturer_statement',
      date: '2026-12-01',
      link: ' ',
      note: ' Their consumer team says so.\n',
    },
    exceptions: [
      { by: 'words', text: ' Reserve ', why: 'evidence', note: ' The reply names it. ' },
      { by: 'barcode', text: '0 99999 00001 6', why: 'look_alike', note: 'Not theirs.' },
    ],
  };

  it('says the maker uses all of the sources only when that’s what was picked', () => {
    const said = (changes: Partial<Typed>) => stated({ ...typed, ...changes }, kb, TODAY);
    const both = { comesFrom: ['slaughter', 'fermentation_additive'] };
    const mix = said({ ...both, usesAll: true });
    expect('stated' in mix && mix.stated.rule).toMatchObject({ ...both, usesAll: true });
    const open = said(both);
    expect('stated' in open && open.stated.rule).not.toHaveProperty('usesAll');
    // Every place there is says nothing when they're left open, and something when it uses them all.
    const every = { comesFrom: ['slaughter', 'fermentation_additive', 'plant'] };
    expect(said(every).problems).toEqual([expect.stringContaining('would say nothing')]);
    expect(said({ ...every, usesAll: true }).problems).toEqual([]);
    expect(said({ usesAll: true }).problems).toEqual([expect.stringContaining('at least two')]);
  });

  it('is the stored one as it was written, and starts from a product’s rule as it is', () => {
    const uses_all = true;
    const comes_from = ['slaughter', 'fermentation_additive'];
    expect(storedRule({ ...BRAND, comes_from, uses_all }).rule.usesAll).toBe(true);
    expect(storedRule({ ...BRAND, comes_from, uses_all: false }).rule).not.toHaveProperty(
      'usesAll',
    );
    // From a database without the column yet.
    expect(storedRule({ ...BRAND, comes_from }).rule).not.toHaveProperty('usesAll');
    const evidence = { id: 'e', file_path: null, link: null, note: 'Both, they say.' };
    const from = (row: Partial<RuleRow>) =>
      startFrom(ruleRow('a', '00099999000016', { comes_from, evidence, ...row }))!.typed;
    expect(from({ uses_all })).toMatchObject({ comesFrom: comes_from, usesAll: true });
    expect(from({})).toMatchObject({ comesFrom: comes_from, usesAll: false });
  });

  it('is trimmed as the database keeps it, so each product’s key is the function’s', () => {
    const result = stated(typed, kb, TODAY);
    expect(result).toMatchObject({
      problems: [],
      stated: {
        name: '[Brand]',
        evidence: { link: null, note: 'Their consumer team says so.' },
        rule: {
          ingredient: 'enzymes',
          exceptions: [{ words: 'Reserve' }, { barcode: '00099999000016' }],
        },
      },
      exceptions: [
        { words: 'Reserve', why: 'evidence', note: 'The reply names it.' },
        { barcode: '00099999000016', why: 'look_alike', note: 'Not theirs.' },
      ],
    });
    expect('stated' in result && 'within' in result.stated.rule).toBe(false);
  });

  it('says what’s missing', () => {
    const problems = (changes: Partial<Typed>) =>
      stated({ ...typed, ...changes }, kb, TODAY).problems;
    expect(problems({ name: ' ' })).toEqual(['Give the brand’s name.']);
    expect(problems({ spot: null })).toEqual(['Pick the ingredient.']);
    expect(problems({ brandTexts: [] })).toEqual(['Pick at least one of the brand’s names.']);
    expect(problems({ comesFrom: [] })).toEqual(['Say where the ingredient comes from.']);
    const all = kb.ingredients.find((i) => i.id === 'enzymes')!.mayComeFrom!;
    expect(problems({ comesFrom: all })).toEqual([
      'That’s every place it can come from, so the brand rule would say nothing.',
    ]);
    expect(problems({ evidence: { ...typed.evidence, kind: null } })).toEqual([
      'Say what the evidence is.',
    ]);
    expect(problems({ evidence: { ...typed.evidence, kind: 'community_report' } })).toEqual([
      'Only a maker’s statement or a certification can make a brand rule.',
    ]);
    expect(problems({ evidence: { ...typed.evidence, note: ' ', date: '2027-01-01' } })).toEqual([
      'The evidence’s date is in the future.',
      'Add the maker’s statement or the certification: a link or a note.',
    ]);
    expect(
      problems({
        exceptions: [typed.exceptions[0]!, { ...typed.exceptions[0]!, text: 'RESERVE' }],
      }),
    ).toEqual(['An exception is listed twice.']);
  });

  it('can start from a product’s rule, with its evidence', () => {
    const evidence = { id: 'e', file_path: null, link: 'https://example.com/', note: null };
    const rule = ruleRow('hand', '00099999000016', { evidence, within_ingredient_id: 'cheese' });
    expect(startFrom(rule)).toEqual({
      search: '[Brand]',
      typed: {
        name: '',
        brandTexts: [],
        brandOwners: [],
        spot: { ingredient: 'enzymes', within: 'cheese' },
        comesFrom: ['fermentation_additive'],
        usesAll: false,
        evidence: {
          kind: 'manufacturer_statement',
          date: '2026-12-01',
          link: 'https://example.com/',
          note: '',
        },
        exceptions: [],
      },
    });
    expect(startFrom({ ...rule, evidence_kind: 'label_qualifier' })).toBeNull();
    expect(startFrom({ ...rule, evidence: null })).toBeNull();
  });

  it('says what’s wrong with an exception', () => {
    const exception = { by: 'words', text: 'Reserve', why: 'evidence', note: 'Named.' } as const;
    expect(sentException({ ...exception, text: '' })).toMatch(/which product or words/);
    expect(sentException({ ...exception, note: ' ' })).toBe('Say why “Reserve” is an exception.');
    expect(sentException({ ...exception, text: '&' })).toMatch(/a letter or a digit/);
    expect(sentException({ ...exception, by: 'barcode', text: '123' })).toMatch(
      /isn’t a whole barcode/,
    );
  });
});

const REAL = storedRule(BRAND);
const judge = (facts: ReturnType<typeof product>, rules = [ruleRow('other', '00099999999999')]) =>
  judgeProduct(readProducts([facts], kb)[0]!, REAL, judgeContext(rules, BRAND.id, RELEASE, TODAY));

describe('the brand’s products', () => {
  const cheddar = product('00099999000016', 'Cheddar');

  it('are read exactly as the function reads them', () => {
    const all = [
      cheddar,
      product('00099999000023', 'Gouda', {
        text: null,
        off: { name: 'Gouda', brands: 'A, B' },
        product: {
          ...cheddar.product,
          brand_id: 'b',
          product_line_id: 'l',
          manufacturer_id: 'm',
        },
      }),
    ];
    for (const facts of all) expect(memberProduct(facts)).toEqual(theirs(facts));
  });

  it('have the spots a rule can be about, the most common first, of the ticked makers only', () => {
    const products = readProducts(
      [
        cheddar,
        product('00099999000023', 'Crackers', { text: CRACKERS }),
        product('00099999000030', 'Jerky', { text: CRACKERS, brand_owner: '[Smokehouse]' }),
        product('00099999000047', 'Salsa', { text: SALSA }),
      ],
      kb,
    );
    const spots = brandSpots(products, REAL.rule, kb);
    expect(spots[0]).toMatchObject({ ingredient: 'enzymes', within: null, products: 2 });
    expect(spots).toContainEqual(
      expect.objectContaining({ ingredient: 'enzymes', within: 'cheese', products: 1 }),
    );
  });

  it('show what an exception keeps out, and the name they print', () => {
    const products = readProducts(
      [
        cheddar,
        product('00099999000023', 'Maker’s Reserve Cheddar'),
        product('00099999000030', 'Reserve jerky', { brand_owner: '[Smokehouse]' }),
      ],
      kb,
    );
    const out = keptOut({ words: 'Reserve', why: 'evidence', note: 'Named.' }, products, REAL.rule);
    expect(out.map((p) => p.barcode)).toEqual(['00099999000023']);
    expect(printedName(products)).toBe('[Brand]');
    expect(printedName([])).toBe('');
  });

  it('say what their answers become, with where the ingredient is', () => {
    const judged = judge(cheddar);
    expect(judged).toMatchObject({ state: 'ready', reason: null, needsOpened: true });
    expect(judged.changes).toEqual([
      'Vegetarian, Jain (Standard) and Jain (Strict): Yes (was Can’t confirm)',
    ]);
    expect(splitStatement(judged.statement).where).toBe('On the list: “enzymes”.');
    expect(splitStatement(judged.statement).says).toMatch(/^The enzymes come only from .+\.$/);
    expect(judged.key).toMatch(/^[0-9a-f]{16}$/);
  });

  it('say why they can’t be covered', () => {
    expect(judge(product('00099999000047', 'Salsa', { text: SALSA })).reason).toBe(
      'It doesn’t have the ingredient there.',
    );
    expect(judge(product('00099999000047', 'Salsa', { text: null })).reason).toBe(
      'We don’t have its ingredient list.',
    );
    expect(judge(product('00099999000047', 'Jerky', { brand_owner: '[Smokehouse]' })).reason).toBe(
      'Its maker isn’t one you ticked.',
    );
    expect(judge(product('00212345000007', 'Cheddar')).reason).toBe(
      'Its barcode is one stores use for their own goods.',
    );
    expect(judge(cheddar, [ruleRow('hand', cheddar.barcode)])).toMatchObject({
      state: 'has_rule',
      ruleId: 'hand',
    });
    expect(
      judge(cheddar, [
        ruleRow('its', cheddar.barcode, { brand_rule_id: BRAND.id, added_by: 'approved' }),
      ]),
    ).toMatchObject({ state: 'member', ruleId: 'its' });
  });

  it('are listed with those it changes first, and the rest together by why', () => {
    const judged = [
      judge(product('00099999000047', 'Salsa', { text: SALSA })),
      judge(product('00099999000030', 'Sharp cheese')),
      judge(product('00099999000054', 'Dip', { text: SALSA })),
      judge(product('00099999000061', 'No list', { text: null })),
      judge(product('00099999000023', 'A cheese')),
    ];
    expect(readyOnes(judged).map((j) => j.title)).toEqual([
      '[Brand] · A cheese',
      '[Brand] · Sharp cheese',
    ]);
    expect(notCovered(judged).map((g) => [g.reason, g.of.length])).toEqual([
      ['It doesn’t have the ingredient there.', 2],
      ['We don’t have its ingredient list.', 1],
    ]);
    expect(withWords(judged, 'cheese SH').map((j) => j.barcode)).toEqual(['00099999000030']);
    expect(withWords(judged, '099999000023').map((j) => j.title)).toEqual(['[Brand] · A cheese']);
  });

  it('come a page at a time', () => {
    const many = Array.from({ length: PAGE_SIZE + 1 }, (_, i) => i);
    expect(pageOf(many, 0)).toMatchObject({ page: 0, of: 2 });
    expect(pageOf(many, 1).items).toEqual([PAGE_SIZE]);
    expect(pageOf(many, 9)).toMatchObject({ page: 1 });
    expect(pageOf([], 3)).toEqual({ items: [], page: 0, of: 1 });
  });
});

describe('ticks', () => {
  const cheddar = judge(product('00099999000016', 'Cheddar'));
  const gouda = judge(product('00099999000023', 'Gouda'));
  const salsa = judge(product('00099999000047', 'Salsa', { text: SALSA }));

  it('are for products it can cover, and can be taken back', () => {
    const marks = marked(new Map(), [cheddar, gouda, salsa], true);
    expect([cheddar, gouda, salsa].map((j) => isMarked(marks, j))).toEqual([true, true, false]);
    expect(isMarked(marked(marks, [gouda], false), gouda)).toBe(false);
  });

  it('don’t count for a product whose list has changed since', () => {
    const marks = marked(new Map(), [cheddar], true);
    expect(isMarked(marks, judge(product(cheddar.barcode, 'Cheddar', { text: CRACKERS })))).toBe(
      false,
    );
  });

  it('stay when only the evidence’s wording changes, though what’s sent doesn’t', () => {
    const marks = marked(new Map(), [cheddar], true);
    const reworded = judgeProduct(
      readProducts([cheddar.facts], kb)[0]!,
      { ...REAL, evidence: { ...REAL.evidence, note: 'Another wording.' } },
      judgeContext([], BRAND.id, RELEASE, TODAY),
    );
    expect(isMarked(marks, reworded)).toBe(true);
    expect(reworded.key).not.toBe(cheddar.key);
  });

  it('come back from the drafts of a run that stopped, if they’re still as confirmed', () => {
    const drafts = [
      { barcode: cheddar.barcode, key: cheddar.key },
      { barcode: gouda.barcode, key: 'ffffffffffffffff' },
    ];
    const marks = marksFromDrafts(drafts, [cheddar, gouda]);
    expect([cheddar, gouda].map((j) => isMarked(marks, j))).toEqual([true, false]);
  });
});
