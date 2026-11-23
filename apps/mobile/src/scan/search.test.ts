import { describe, expect, it } from 'vitest';

import { fromOpenFoodFacts, readMatches, searchProducts, typedBarcode } from './search';

/** `search_products`' rows, as the database function returns them. */
const ROWS = [
  {
    barcode: '00012345678905',
    name: 'CHEDDAR CRACKERS',
    brand: '[BRAND]',
    size: null,
    has_ingredients: true,
    source: 'usda',
    source_date: '2023-09-18',
    photo: '001/234/567/8905/front_en.3',
    claims: ['gluten_free'],
  },
  {
    barcode: '00098765432109',
    name: 'Cheddar Crackers',
    brand: '',
    size: '7 oz',
    has_ingredients: false,
    source: null,
    source_date: null,
    photo: null,
    claims: null,
  },
];

describe('searchProducts', () => {
  it('searches by the trimmed text and reads the rows', async () => {
    const calls: unknown[] = [];
    const api = {
      rpc: async <T>(name: string, args: Record<string, unknown>) => {
        calls.push([name, args]);
        return ROWS as T;
      },
    };
    const matches = await searchProducts(api, '  cheddar crackers ');
    expect(calls).toEqual([['search_products', { search: 'cheddar crackers', max_results: 20 }]]);
    expect(matches).toEqual([
      {
        barcode: '00012345678905',
        name: 'CHEDDAR CRACKERS',
        brand: '[BRAND]',
        size: null,
        hasIngredients: true,
        source: 'usda',
        sourceDate: '2023-09-18',
        photo: '001/234/567/8905/front_en.3',
        claims: ['gluten_free'],
      },
      {
        barcode: '00098765432109',
        name: 'Cheddar Crackers',
        brand: null,
        size: '7 oz',
        hasIngredients: false,
        source: null,
        sourceDate: null,
        photo: null,
        claims: [],
      },
    ]);
  });

  it('doesn’t search until three letters are typed', async () => {
    const api = {
      rpc: async () => {
        throw new Error('should not be called');
      },
    };
    expect(await searchProducts(api, ' ch ')).toEqual([]);
  });
});

describe('readMatches', () => {
  it('leaves out rows it can’t read', () => {
    expect(readMatches([null, { barcode: '1' }, { name: 'x' }, ROWS[0]])).toHaveLength(1);
  });

  it('refuses something that isn’t a list', () => {
    expect(() => readMatches({ error: 'x' })).toThrow();
  });

  it('keeps only the first row of a barcode found twice, by its USDA and Open Food Facts names', () => {
    const offRow = { ...ROWS[0], name: 'Cheddar Crackers Original', source: 'open_food_facts' };
    const matches = readMatches([ROWS[0], ROWS[1], offRow]);
    expect(matches.map((m) => [m.barcode, m.name])).toEqual([
      ['00012345678905', 'CHEDDAR CRACKERS'],
      ['00098765432109', 'Cheddar Crackers'],
    ]);
  });
});

describe('fromOpenFoodFacts', () => {
  it('knows which results show Open Food Facts data, for its credit', () => {
    const [usdaWithClaims, noList] = readMatches(ROWS);
    expect(fromOpenFoodFacts(usdaWithClaims!)).toBe(true);
    expect(fromOpenFoodFacts(noList!)).toBe(false);
    expect(fromOpenFoodFacts({ ...noList!, source: 'open_food_facts' })).toBe(true);
  });
});

describe('typedBarcode', () => {
  it('recognizes the numbers under a barcode, however they’re spaced', () => {
    expect(typedBarcode('0 12345 67890 5')).toBe('012345678905');
    expect(typedBarcode('012345678905')).toBe('012345678905');
  });

  it('ignores names and numbers that aren’t a valid barcode', () => {
    expect(typedBarcode('cheddar crackers')).toBeNull();
    expect(typedBarcode('7 oz')).toBeNull();
    expect(typedBarcode('012345678901')).toBeNull();
  });
});
