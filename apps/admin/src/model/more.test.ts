import { describe, expect, it } from 'vitest';
import {
  approvalKey,
  buildRelease,
  checkApproval,
  knowledgeBase as kb,
  labelFingerprint,
  labelPlaces,
  matchLabel,
  parseLabel,
} from '@isitfoods/engine';
import type { Lookup, RuleRow } from '../api/types.ts';
import { candidates, matching, reusableEvidence, selectionKey, statements } from './more.ts';

const TODAY = '2026-11-25';
const RELEASE = buildRelease(kb, []);
const LIST = 'Roasted peanuts, sugar, salt.';

const lookup = (barcode: string, name: string, text: string | null = LIST): Lookup => ({
  barcode,
  found: true,
  product: {
    name,
    brand: '[Brand]',
    size: '64 oz',
    claims: null,
    brand_id: null,
    product_line_id: null,
    manufacturer_id: null,
  },
  ingredients:
    text === null
      ? null
      : { text, source: 'usda', source_date: '2026-04-01', fingerprint: labelFingerprint(text) },
  attribution: null,
});

const rule = ({ scope_id = '00012345678905', ...overrides }: Partial<RuleRow> = {}): RuleRow => ({
  id: 'one',
  scope: 'product',
  scope_id,
  market: 'US',
  product: { name: 'Creamy', brand: '[Brand]' },
  ingredient_id: 'sugar',
  within_ingredient_id: null,
  comes_from: ['plant'],
  evidence_kind: 'manufacturer_statement',
  evidence_date: '2026-11-01',
  status: 'active',
  verified_at: null,
  created_at: '',
  updated_at: '',
  submission_id: null,
  labels: [
    {
      barcode: scope_id,
      fingerprint: labelFingerprint(LIST),
      checked_at: '',
      current_fingerprint: labelFingerprint(LIST),
    },
  ],
  evidence: { id: 'e', file_path: null, link: 'https://example.com/faq', note: ' All cane. ' },
  ...overrides,
});

const evidence = () => {
  const reused = reusableEvidence(rule());
  if (typeof reused === 'string') throw new Error(reused);
  return reused;
};
const among = (lookups: Lookup[], rules: RuleRow[] = [rule()], which = rule()) =>
  candidates(which, evidence(), lookups, rules, RELEASE, TODAY);

describe('evidence for more products', () => {
  it('is the rule’s own link and note, kind and date', () => {
    expect(evidence()).toEqual({
      kind: 'manufacturer_statement',
      date: '2026-11-01',
      own: { link: 'https://example.com/faq', note: 'All cane.' },
    });
  });

  it('isn’t what one package says, a shopper’s word, or only a photo', () => {
    for (const not of [
      { evidence_kind: 'label_qualifier' as const },
      { evidence_kind: 'community_report' as const },
      { evidence: { id: 'e', file_path: 'a.jpg', link: null, note: ' ' } },
      { evidence: null },
      { status: 'retired' as const },
      { scope: 'brand' as const },
      // Its own list has changed, so the evidence may be about the old recipe.
      { labels: [{ ...rule().labels[0]!, current_fingerprint: 'v2:other' }] },
    ]) {
      expect(reusableEvidence(rule(not)), JSON.stringify(not)).toBeTypeOf('string');
    }
  });
});

describe('the brand’s other products', () => {
  it('have the ingredient, and say what the same rule changes for each', () => {
    const found = among([
      lookup('00012345678905', 'Creamy'),
      lookup('00098765432109', 'Creamy, large'),
      lookup('00012345678912', 'With honey', 'Roasted peanuts, sugar, honey, salt.'),
      lookup('00012345678929', 'No sugar added', 'Roasted peanuts, salt.'),
      lookup('00012345678936', 'No list', null),
    ]);
    expect(found.map((c) => [c.title, c.state, c.changes])).toEqual([
      // The rule's own product isn't one of the others.
      [
        '[Brand] · Creamy, large',
        'ready',
        ['Vegan: Yes', 'Jain (Standard): Yes', 'Jain (Strict): Yes'],
      ],
      // Honey still decides it: the rule is about the sugar alone.
      ['[Brand] · With honey', 'ready', []],
    ]);
  });

  it('keep the rule’s place on the list', () => {
    const cheese = rule({
      ingredient_id: 'enzymes',
      within_ingredient_id: 'cheese',
      comes_from: ['fermentation_additive'],
    });
    const inside = 'Wheat flour, cheese (milk, cultures, salt, enzymes), salt.';
    const found = among(
      [
        lookup('00098765432109', 'Crackers', inside),
        lookup('00012345678912', 'Bread', 'Wheat flour, enzymes, salt.'),
      ],
      [cheese],
      cheese,
    );
    expect(found.map((c) => c.title)).toEqual(['[Brand] · Crackers']);
  });

  it('can’t be ticked with a rule already, or when the engine refuses', () => {
    const has = rule({ id: 'two', scope_id: '00098765432109', comes_from: ['beet_sugar'] });
    const found = among(
      [
        lookup('00012345678912', 'Beet', 'Roasted peanuts, beet sugar, sugar, salt.'),
        lookup('00098765432109', 'Has one'),
        lookup('00012345678929', 'Ready'),
      ],
      [rule(), has, rule({ id: 'three', scope_id: '00012345678929', status: 'retired' })],
    );
    const states = new Map(found.map((c) => [c.title, [c.state, c.reason]]));
    expect(states.get('[Brand] · Ready')).toEqual(['ready', null]);
    expect(states.get('[Brand] · Has one')).toEqual([
      'has_rule',
      'It has a rule for this already.',
    ]);
    // Every place it can come from is no rule at all, for any of them.
    const nothing = rule({ comes_from: ['plant', 'beet_sugar', 'processing_aid'] });
    expect(among([lookup('00098765432109', 'Other')], [nothing], nothing)[0]).toMatchObject({
      state: 'refused',
      reason: expect.stringContaining('would say nothing'),
    });
  });

  it('give the key the function works out for that product', () => {
    const [found] = among([lookup('00098765432109', 'Large')]);
    const label = matchLabel(parseLabel(LIST), kb);
    const list = { text: LIST, fingerprint: labelFingerprint(LIST) };
    const said = { ...evidence(), photo: false, link: false, note: false };
    const check = checkApproval(
      [{ ingredient: 'sugar', within: null, comesFrom: ['plant'] }],
      said,
      {
        product: { barcode: '00098765432109' },
        list,
        label,
        places: labelPlaces(label, kb),
        // The function reads every active rule for the ingredients on the list.
        rules: [
          {
            id: 'one',
            scope: 'product',
            scopeId: '00012345678905',
            market: 'US',
            ingredient: 'sugar',
            comesFrom: ['plant'],
            verifiedLabels: [{ product: '00012345678905', fingerprint: labelFingerprint(LIST) }],
            evidence: { kind: 'manufacturer_statement', date: '2026-11-01' },
          },
        ],
        kb,
        today: TODAY,
        listChanged: false,
        existing: null,
      },
    );
    expect(found!.key).toBe(
      approvalKey(check, list, RELEASE.version, said, null, '00098765432109'),
    );
    // And the same once others of the brand have the rule: it only says what one already did.
    const later = among(
      [lookup('00098765432109', 'Large')],
      [rule(), rule({ id: 'two', scope_id: '00012345678912' })],
    );
    expect(later[0]!.key).toBe(found!.key);
  });
});

describe('a selection', () => {
  const all = among([
    lookup('00098765432109', 'Creamy'),
    lookup('00012345678912', 'Crunchy', 'Roasted peanuts, sugar (sugar), salt.'),
  ]);

  it('is found by name, size or barcode, typed as printed or not', () => {
    const titles = (typed: string) => matching(all, typed).map((c) => c.title);
    expect(titles('')).toHaveLength(2);
    expect(titles('crunchy 64')).toEqual(['[Brand] · Crunchy']);
    expect(titles('0 98765 43210 9')).toEqual(['[Brand] · Creamy']);
    expect(titles('012345678912')).toEqual(['[Brand] · Crunchy']);
    expect(titles('smooth')).toEqual([]);
  });

  it('is confirmed as each different statement with its products, and as exactly these', () => {
    const [one] = all;
    const twice = among([
      lookup('00098765432109', 'Creamy'),
      lookup('00012345678912', 'Swirl', 'Roasted peanuts, sugar, jam (berries, sugar), salt.'),
      lookup('00012345678929', 'Crunchy'),
    ]);
    const said = statements(twice);
    expect(said.map((s) => s.of.map((c) => c.lookup.product?.name))).toEqual([
      ['Creamy', 'Crunchy'],
      ['Swirl'],
    ]);
    expect(said[0]!.text).toBe(
      'The sugar comes only from other plants. Not from sugar refined from beets or animal-derived processing aids. On the list: “sugar”.',
    );
    expect(said[1]!.text).not.toBe(said[0]!.text);
    expect(selectionKey(all)).not.toBe(selectionKey([one!]));
    expect(selectionKey([one!])).not.toBe(selectionKey([{ ...one!, key: 'changed' }]));
  });
});
