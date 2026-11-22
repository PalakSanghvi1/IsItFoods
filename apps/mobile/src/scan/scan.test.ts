import { knowledgeBase as kb } from '@isitfoods/engine';
import { describe, expect, it } from 'vitest';

import { defaultPreferences, setDietEnabled, setSetting } from '../diets/preferences';
import { claimLabels, readClaims } from './claims';
import { lookUpBarcode, readLookup, type ProductLookup } from './lookup';
import { photoCredit, photoUrl, readPhoto } from './photo';
import {
  checkLabelNote,
  displayName,
  labelVerdicts,
  listOrigin,
  printedBarcode,
  productName,
  sourceLine,
} from './product';
import {
  addScan,
  readRecentScans,
  RECENT_SCANS_KEPT,
  savedLookup,
  scanDateLabel,
  updateScan,
} from './recent';

/** `lookup_product`'s answer for a USDA product, in the shape the database function returns. */
const usdaAnswer = {
  barcode: '00012345678905',
  found: true,
  product: {
    name: 'CHEDDAR CRACKERS',
    brand: '[Brand]',
    brand_owner: '[Brand] Foods Inc.',
    size: '7 oz',
    brand_id: '7d2c0d1e-0000-4000-8000-000000000001',
    product_line_id: null,
    manufacturer_id: '7d2c0d1e-0000-4000-8000-000000000002',
    claims: ['gluten_free', 'made_up_claim'],
  },
  ingredients: {
    text: 'Enriched wheat flour, cheese (milk, cultures, salt, enzymes), whey, salt.',
    source: 'usda',
    source_date: '2025-05-01',
    fingerprint: 'f1',
    parsed: null,
  },
  check_label: true,
  check_label_reasons: ['database', 'old'],
  attribution: null,
  photo: '001/234/567/8905/front_en.3',
};

/** The same for an Open Food Facts product, which comes with the credit its license asks for. */
const offAnswer = {
  barcode: '00000000724807',
  found: true,
  product: { name: 'Cottage Cheese', brand: '[Brand]', brand_owner: null, size: null },
  ingredients: {
    text: 'Cultured skim milk, salt.',
    source: 'open_food_facts',
    source_date: '2026-03-14',
    fingerprint: 'f2',
    parsed: null,
  },
  check_label: true,
  check_label_reasons: ['database'],
  attribution: {
    text: 'Contains data from Open Food Facts, available under the Open Database License.',
    url: 'https://world.openfoodfacts.org/product/724807',
    license_url: 'https://opendatacommons.org/licenses/odbl/1.0/',
  },
};

const notFoundAnswer = {
  barcode: '00099999999993',
  found: false,
  product: null,
  ingredients: null,
  check_label: true,
  check_label_reasons: ['missing'],
  attribution: null,
};

describe('lookUpBarcode', () => {
  it('looks up the 14-digit form of what the scanner read', async () => {
    const calls: unknown[] = [];
    const api = {
      rpc: async <T>(name: string, args: Record<string, unknown>) => {
        calls.push([name, args]);
        return usdaAnswer as T;
      },
    };
    // A UPC-A as printed, which iOS reports as a 13-digit EAN with a leading zero.
    const found = await lookUpBarcode(api, '0012345678905');
    expect(calls).toEqual([['lookup_product', { barcode: '00012345678905' }]]);
    expect(found?.product?.name).toBe('CHEDDAR CRACKERS');
  });

  it('skips the lookup for a code that isn’t a valid product barcode', async () => {
    const api = {
      rpc: async () => {
        throw new Error('should not be called');
      },
    };
    expect(await lookUpBarcode(api, '012345678901')).toBeNull();
    expect(await lookUpBarcode(api, 'https://example.com')).toBeNull();
  });
});

describe('readLookup', () => {
  it('reads a USDA product', () => {
    expect(readLookup(usdaAnswer)).toEqual({
      barcode: '00012345678905',
      found: true,
      product: {
        name: 'CHEDDAR CRACKERS',
        brand: '[Brand]',
        size: '7 oz',
        claims: ['gluten_free'],
        brandId: '7d2c0d1e-0000-4000-8000-000000000001',
        productLineId: null,
        manufacturerId: '7d2c0d1e-0000-4000-8000-000000000002',
      },
      ingredients: {
        text: 'Enriched wheat flour, cheese (milk, cultures, salt, enzymes), whey, salt.',
        source: 'usda',
        sourceDate: '2025-05-01',
        fingerprint: 'f1',
      },
      checkLabel: true,
      checkLabelReasons: ['database', 'old'],
      attribution: null,
      photo: '001/234/567/8905/front_en.3',
    } satisfies ProductLookup);
  });

  it('reads a product without claims, from before there were claims', () => {
    expect(readLookup(offAnswer).product?.claims).toEqual([]);
  });

  it('reads the package photo only when it’s a photo on Open Food Facts', () => {
    expect(readLookup({ ...usdaAnswer, photo: 'https://example.com/a.jpg' }).photo).toBeNull();
    // An answer, or a saved scan, from before there were photos.
    expect(readLookup(offAnswer).photo).toBeNull();
  });

  it('keeps the Open Food Facts credit', () => {
    expect(readLookup(offAnswer).attribution).toEqual({
      text: 'Contains data from Open Food Facts, available under the Open Database License.',
      url: 'https://world.openfoodfacts.org/product/724807',
      licenseUrl: 'https://opendatacommons.org/licenses/odbl/1.0/',
    });
  });

  it('reads an unknown barcode', () => {
    expect(readLookup(notFoundAnswer)).toMatchObject({
      found: false,
      product: null,
      ingredients: null,
      checkLabelReasons: ['missing'],
    });
  });

  it('treats an empty ingredient list as no list', () => {
    const blank = { ...usdaAnswer, ingredients: { ...usdaAnswer.ingredients, text: '  ' } };
    expect(readLookup(blank).ingredients).toBeNull();
  });

  it('reads back a saved copy of what it returned', () => {
    const lookup = readLookup(offAnswer);
    expect(readLookup(JSON.parse(JSON.stringify(lookup)))).toEqual(lookup);
  });

  it('refuses something that isn’t a lookup', () => {
    expect(() => readLookup(null)).toThrow();
    expect(() => readLookup({ found: true })).toThrow('barcode');
  });

  it('reads a product saved from a label photo, which has no name yet', () => {
    const lookup = readLookup({ ...usdaAnswer, product: { name: null, brand: null } });
    expect(lookup.product?.name).toBe('');
    expect(productName(lookup.product!.name, null)).toBe('Unnamed product');
  });
});

describe('recent scans', () => {
  const crackers = { scannedAt: '2026-11-09T15:00:00.000Z', lookup: readLookup(usdaAnswer) };
  const cheese = { scannedAt: '2026-11-09T16:00:00.000Z', lookup: readLookup(offAnswer) };

  it('puts the newest scan first, and moves a product scanned again to the top', () => {
    let list = addScan([], crackers);
    list = addScan(list, cheese);
    expect(list.map((s) => s.lookup.barcode)).toEqual(['00000000724807', '00012345678905']);
    const again = { ...crackers, scannedAt: '2026-11-09T17:00:00.000Z' };
    list = addScan(list, again);
    expect(list).toEqual([again, cheese]);
  });

  it(`keeps the newest ${RECENT_SCANS_KEPT}`, () => {
    let list: ReturnType<typeof addScan> = [];
    for (let i = 0; i < RECENT_SCANS_KEPT + 5; i++) {
      list = addScan(list, { ...crackers, lookup: { ...crackers.lookup, barcode: String(i) } });
    }
    expect(list).toHaveLength(RECENT_SCANS_KEPT);
    expect(list[0]!.lookup.barcode).toBe(String(RECENT_SCANS_KEPT + 4));
  });

  it('replaces a product’s lookup with a newer one in place', () => {
    const newer = { ...crackers.lookup, checkLabelReasons: ['database' as const] };
    expect(updateScan([cheese, crackers], newer)).toEqual([
      cheese,
      { scannedAt: crackers.scannedAt, lookup: newer },
    ]);
  });

  it('reads saved scans back, dropping entries it can’t read', () => {
    const saved = JSON.parse(
      JSON.stringify([
        cheese,
        { scannedAt: 'not a date', lookup: crackers.lookup },
        { scannedAt: crackers.scannedAt, lookup: { found: true } },
        { scannedAt: crackers.scannedAt, lookup: readLookup(notFoundAnswer) },
        crackers,
      ]),
    );
    expect(readRecentScans(saved)).toEqual([cheese, crackers]);
    expect(readRecentScans(null)).toEqual([]);
    expect(readRecentScans({})).toEqual([]);
  });

  it('finds the copy the phone has of a product, for opening it without a connection', () => {
    const unknown = { ...readLookup(notFoundAnswer), barcode: '00099999999990' };
    const newer = { ...crackers.lookup, checkLabelReasons: ['database' as const] };
    const lookups = { [unknown.barcode]: unknown, [newer.barcode]: newer };
    // As the scanner reads it: the 12-digit UPC.
    expect(savedLookup({}, [cheese, crackers], '012345678905')).toBe(crackers.lookup);
    // This app start's lookup comes first.
    expect(savedLookup(lookups, [crackers], '012345678905')).toBe(newer);
    // A barcode we didn't have isn't a saved product: it may have been added since.
    expect(savedLookup(lookups, [], '099999999990')).toBeUndefined();
    expect(savedLookup({}, [cheese], '012345678905')).toBeUndefined();
    expect(savedLookup(lookups, [crackers], 'not a barcode')).toBeUndefined();
  });

  it('labels when each was scanned', () => {
    const now = new Date(2026, 10, 9, 18, 0); // Mon Nov 9, 2026, local time
    const at = (y: number, m: number, d: number, h = 9) => new Date(y, m, d, h).toISOString();
    expect(scanDateLabel(at(2026, 10, 9, 0), now)).toBe('Today');
    expect(scanDateLabel(at(2026, 10, 8, 23), now)).toBe('Yesterday');
    expect(scanDateLabel(at(2026, 10, 4), now)).toBe('Wed');
    expect(scanDateLabel(at(2026, 10, 2), now)).toBe('Nov 2');
    expect(scanDateLabel(at(2025, 11, 30), now)).toBe('Dec 30, 2025');
  });
});

describe('package photos', () => {
  it('links to the photo on Open Food Facts, small for lists and large for the result', () => {
    expect(photoUrl('004/400/008/3779/front_en.9', 'small')).toBe(
      'https://images.openfoodfacts.org/images/products/004/400/008/3779/front_en.9.200.jpg',
    );
    expect(photoUrl('12345678/front_fr.2', 'large')).toBe(
      'https://images.openfoodfacts.org/images/products/12345678/front_fr.2.400.jpg',
    );
  });

  it('accepts only where a photo is, never a link or a path elsewhere', () => {
    expect(readPhoto('004/400/008/3779/front_en.9')).toBe('004/400/008/3779/front_en.9');
    expect(readPhoto('../../example.com/front_en.1')).toBeNull();
    expect(readPhoto('https://example.com/front_en.1')).toBeNull();
    expect(readPhoto('front_en.1')).toBeNull();
    expect(readPhoto(42)).toBeNull();
  });

  it('credits Open Food Facts under the photo’s license', () => {
    expect(photoCredit(1)).toBe(
      'Package photo from Open Food Facts contributors, under CC BY-SA 3.0.',
    );
    expect(photoCredit(3)).toBe(
      'Package photos from Open Food Facts contributors, under CC BY-SA 3.0.',
    );
  });
});

describe('product display', () => {
  it('puts names listed in capitals into title case, and leaves others alone', () => {
    expect(displayName('SNACKING ROUND MUESLI BUNS')).toBe('Snacking Round Muesli Buns');
    expect(displayName('GIANT, SHREDDED PARMESAN CHEESE')).toBe('Giant, Shredded Parmesan Cheese');
    expect(displayName("[BRAND]'S FRUIT & GRAIN SNACKS")).toBe("[Brand]'s Fruit & Grain Snacks");
    expect(displayName('Organic Fat Free Cottage Cheese')).toBe('Organic Fat Free Cottage Cheese');
    expect(displayName('100%')).toBe('100%');
  });

  it('leaves out of a name the brand at its start and a flavor it already says', () => {
    expect(productName('[BRAND], APPLE CINNAMON PANCAKE MIX', '[BRAND]')).toBe(
      'Apple Cinnamon Pancake Mix',
    );
    expect(productName('BUTTERMILK COMPLETE PANCAKE MIX, BUTTERMILK', '[BRAND]')).toBe(
      'Buttermilk Complete Pancake Mix',
    );
    expect(
      productName('LIGHT & FLUFFY BUTTERMILK PANCAKE MIX, LIGHT & FLUFFY BUTTERMILK', null),
    ).toBe('Light & Fluffy Buttermilk Pancake Mix');
    expect(productName('[BRAND], PANCAKES, BUTTERMILK, BUTTERMILK', '[BRAND]')).toBe(
      'Pancakes, Buttermilk',
    );
  });

  it('keeps what a name says only once', () => {
    expect(productName('COMPLETE PANCAKE MIX, BLUEBERRY', '[BRAND]')).toBe(
      'Complete Pancake Mix, Blueberry',
    );
    expect(productName('[BRAND]', '[BRAND]')).toBe('[Brand]');
    expect(productName('1,000 ISLAND DRESSING', null)).toBe('1,000 Island Dressing');
    expect(productName('Chewy cookies', '[Brand]')).toBe('Chewy cookies');
  });

  it('reads only the claims it knows, and shows those the name doesn’t say', () => {
    expect(readClaims(['organic', 'vegan', 'toString', 3])).toEqual(['organic']);
    expect(readClaims(null)).toEqual([]);
    expect(claimLabels(['gluten_free', 'organic'], 'Chewy Cookies')).toEqual([
      'Gluten free',
      'Organic',
    ]);
    expect(claimLabels(['gluten_free', 'organic'], 'GLUTEN-FREE PANCAKE MIX')).toEqual(['Organic']);
    expect(claimLabels(['no_added_sugar', 'sugar_free'], 'Zero Sugar Syrup')).toEqual([
      'No added sugar',
    ]);
  });

  it('says where the ingredients came from, and when', () => {
    expect(sourceLine(readLookup(usdaAnswer).ingredients!)).toBe(
      'Ingredients from USDA data, May 2025',
    );
    expect(sourceLine(readLookup(offAnswer).ingredients!)).toBe(
      'Ingredients from Open Food Facts, Mar 2026',
    );
  });

  it('says where a list came from and when, in short', () => {
    expect(listOrigin('open_food_facts', '2026-06-05')).toBe('Open Food Facts, Jun 2026');
    expect(listOrigin('label_photo', '2026-11-17')).toBe('a label photo, Nov 2026');
  });

  it('prints a barcode the way it appears under the bars', () => {
    expect(printedBarcode('00044000083779')).toBe('0 44000 08377 9');
    expect(printedBarcode('05330503434565')).toBe('5 330503 434565');
    expect(printedBarcode('10012345678902')).toBe('10012345678902');
  });

  it('says why the label is worth checking', () => {
    expect(checkLabelNote(['database', 'old'])).toBe(
      'From a database, not a label photo · More than 6 months old',
    );
    expect(checkLabelNote(['old'])).toBe('More than 6 months old');
    expect(checkLabelNote([])).toBeNull();
  });

  it('judges the list for each checked diet with the shopper’s settings', () => {
    let prefs = setDietEnabled(defaultPreferences(kb), 'vegetarian', true);
    prefs = setDietEnabled(prefs, 'jain', true);
    const text = readLookup(usdaAnswer).ingredients!.text;
    expect(labelVerdicts(text, prefs, kb)).toEqual([
      { dietId: 'vegetarian', name: 'Vegetarian', verdict: 'cant_confirm' },
      { dietId: 'jain', name: 'Jain · Standard', verdict: 'cant_confirm' },
    ]);
    expect(labelVerdicts('Whey, salt.', prefs, kb)[0]!.verdict).toBe('cant_confirm');
    prefs = setSetting(prefs, kb, 'vegetarian', 'veg_avoid_rennet_byproducts', false);
    expect(labelVerdicts('Whey, salt.', prefs, kb)[0]!.verdict).toBe('yes');
  });
});
