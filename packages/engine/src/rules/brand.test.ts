import { describe, expect, it } from 'vitest';
import { knowledgeBase } from '../knowledge-base';
import {
  brandRuleProblems,
  brandTakesIn,
  brandWords,
  isStoreBarcode,
  nameWords,
  productBrands,
  sameProduct,
  type BrandProduct,
  type BrandRule,
} from './brand';
import { labelFingerprint } from './fingerprint';

/**
 * Products as the hosted project had them on 2026-12-14, read in read-only transactions: the
 * barcode, USDA's name, brand and maker (or Open Food Facts' name and brands), and the current
 * list with its fingerprint. `covered` ones had an active product rule.
 */
interface Fixture extends BrandProduct {
  list?: string;
  fingerprint?: string;
  covered?: boolean;
}

type Named = Fixture & { name: string };

const BELGIOIOSO_LIST = 'CULTURED MILK, ENZYMES, SALT';
const SARGENTO_LIST = 'PASTEURIZED MILK, CHEESE CULTURE, SALT, ENZYMES.';
const SKIPPY_SPREAD_LIST = 'ROASTED PEANUTS, SUGAR, PALM OIL, SALT';
const SKIPPY_JAR_LIST =
  'ROASTED PEANUTS, SUGAR, HYDROGENATED VEGETABLE OIL (COTTONSEED, SOYBEAN AND RAPESEED OIL) TO ' +
  'PREVENT SEPARATION, SALT.';
const TILLAMOOK_LIST = 'CULTURED MILK, SALT, ENZYMES, ANNATTO (COLOR).';

const belgioioso = (barcode: string, name: string, covered = false): Named => ({
  barcode,
  name,
  brandName: 'BELGIOIOSO',
  brandOwner: 'Belgioioso Cheese, Inc.',
  list: BELGIOIOSO_LIST,
  fingerprint: 'v2:7f96a4ff2e6cf931',
  covered,
});
const sargento = (barcode: string, name: string, covered = false): Named => ({
  barcode,
  name,
  brandName: 'SARGENTO',
  brandOwner: 'Sargento Foods Inc',
  list: SARGENTO_LIST,
  fingerprint: 'v2:1ba84b0ed640b760',
  covered,
});
const tillamook = (barcode: string, name: string, covered = false): Named => ({
  barcode,
  name,
  brandName: 'TILLAMOOK',
  brandOwner: 'Tillamook County Creamery Association',
  list: TILLAMOOK_LIST,
  fingerprint: 'v2:88363c2a738be5dc',
  covered,
});

const P = {
  // BelGioioso's Vegetarian Parmesan is covered: its enzymes aren't from animals. Its Asiago and
  // Sharp Provolone have exactly its list, but aren't on the maker's list of vegetarian cheeses.
  vegetarianParmesan: belgioioso('00031142520101', 'VEGETARIAN PARMESAN CHEESE', true),
  asiago: belgioioso('00031142534153', 'ASIAGO CHEESE'),
  sharpProvolone: belgioioso('00031142852806', 'SHARP PROVOLONE CHEESE'),
  // Open Food Facts' only, with its brands as it prints them.
  offParmesan: {
    barcode: '00037724000078',
    off: { name: 'Parmesan Cheese', brands: 'Bel Gioioso,Belgioioso' },
  },
  offMozzarella: {
    barcode: '00031142010053',
    off: { name: 'Fresh Mozzarella Cheese', brands: 'Belgioioso, Mauro & Gianni' },
  },
  offRicotta: {
    barcode: '00031142001655',
    off: { name: 'Mini Ricotta', brands: 'Bel Gioioso,  Belgioioso Cheese  Inc.' },
  },

  // Sargento's Medium Asiago is covered: its enzymes are from slaughter. 17 more of its cheeses have
  // exactly its list, among them Baby Swiss and Creamy Havarti.
  mediumAsiago: sargento('00046100019948', 'MEDIUM ASIAGO', true),
  babySwiss: sargento('00046100002308', 'BABY SWISS THIN CHEESE SLICES, BABY SWISS'),
  creamyHavarti: sargento('00046100019962', 'CREAMY HAVARTI'),
  // Two sizes of one cheese, neither covered: 14 oz and 10.5 oz.
  swiss14: sargento('00046100201701', 'SLICED SWISS NATURAL CHEESE, SWISS'),
  swiss10: sargento('00046100001707', 'SWISS SLICED NATURAL CHEESE, SWISS'),

  // Skippy: the covered jars are Hormel's (037600), with a certification from 2023. USDA also has
  // jars that Unilever Bestfoods made (048001), one with exactly a covered jar's list and name.
  hormelSpread: {
    barcode: '00037600105699',
    name: 'CREAMY  PEANUT BUTTER SPREAD',
    brandName: 'SKIPPY',
    brandOwner: 'Hormel Foods Corporation',
    list: SKIPPY_SPREAD_LIST,
    fingerprint: 'v2:d7ba2715643c7c8b',
    covered: true,
  },
  unileverSpread: {
    barcode: '00048001232020',
    name: 'SKIPPY, CREAMY SPREAD, PEANUT BUTTER, PEANUT BUTTER',
    brandName: 'SKIPPY',
    brandOwner: 'Unilever Bestfoods North America',
    list: SKIPPY_SPREAD_LIST,
    fingerprint: 'v2:d7ba2715643c7c8b',
  },
  creamyJar: {
    barcode: '00037600230933',
    name: 'CREAMY PEANUT BUTTER',
    brandName: 'SKIPPY',
    brandOwner: 'Hormel Foods Corporation',
    list: SKIPPY_JAR_LIST,
    fingerprint: 'v2:03b578c13c63b29b',
    covered: true,
  },
  plainJar: {
    barcode: '00037600309806',
    name: 'SKIPPY, PEANUT BUTTER',
    brandName: 'SKIPPY',
    brandOwner: 'Hormel Foods Corporation',
    list: SKIPPY_JAR_LIST,
    fingerprint: 'v2:03b578c13c63b29b',
  },

  // Tillamook: a sharp cheddar with a store's barcode, where USDA prints the maker and no brand.
  // 28 covered Tillamook cheeses have its list, one of them with its name.
  storeCheddar: {
    barcode: '00218063407661',
    name: 'TILLAMOOK, SHARP CHEDDAR CHEESE',
    brandName: null,
    brandOwner: 'TILLAMOOK',
    list: TILLAMOOK_LIST,
    fingerprint: 'v2:88363c2a738be5dc',
  },
  sharpCheddar: tillamook('00072830006026', 'SHARP CHEDDAR CHEESE', true),
  mediumCheddar32oz: tillamook('00072830002011', 'MEDIUM CHEDDAR CHEESE, MEDIUM CHEDDAR', true),
  mediumCheddar5lb: tillamook('00072830005012', 'MEDIUM CHEDDAR CHEESE, MEDIUM CHEDDAR', true),
  thickCut: tillamook(
    '00072830008020',
    'SHARP CHEDDAR FARMSTYLE THICK CUT CHEESE, SHARP CHEDDAR',
    true,
  ),
  // USDA has these two without a maker.
  loaf8oz: {
    barcode: '00072830005524',
    name: 'Tillamook Sharp Cheddar Cheese Loaf - 8oz',
    brandName: 'Tillamook',
    brandOwner: null,
    list: TILLAMOOK_LIST,
    fingerprint: 'v2:88363c2a738be5dc',
    covered: true,
  },
  loaf32oz: {
    barcode: '00072830002028',
    name: 'Tillamook Sharp Cheddar Cheese Loaf - 32oz',
    brandName: 'Tillamook',
    brandOwner: null,
    list: TILLAMOOK_LIST,
    fingerprint: 'v2:88363c2a738be5dc',
    covered: true,
  },
  // A look-alike brand: another company's jerky.
  jerky: {
    barcode: '00051943000022',
    name: 'PEPPERED BEEF JERKY',
    brandName: 'TILLAMOOK COUNTRY SMOKER',
    brandOwner: 'Tillamook Country Smoker Inc',
  },
} satisfies Record<string, Fixture>;

/** A brand rule for the enzymes in a brand's cheeses, with what the test changes. */
function rule(overrides: Partial<BrandRule> = {}): BrandRule {
  return {
    brandTexts: ['tillamook'],
    brandOwners: ['tillamook county creamery association'],
    market: 'US',
    ingredient: 'enzymes',
    comesFrom: ['fermentation_additive'],
    evidence: { kind: 'manufacturer_statement', date: '2026-11-25' },
    exceptions: [],
    ...overrides,
  };
}

const BELGIOIOSO = rule({
  brandTexts: ['belgioioso'],
  brandOwners: ['belgioioso cheese, inc.'],
  comesFrom: ['fermentation_additive', 'plant'],
});
const SARGENTO = rule({
  brandTexts: ['sargento'],
  brandOwners: ['sargento foods inc'],
  comesFrom: ['slaughter'],
});
const SKIPPY = rule({
  brandTexts: ['skippy'],
  brandOwners: ['hormel foods corporation'],
  ingredient: 'sugar',
  comesFrom: ['plant'],
  evidence: { kind: 'certification', date: '2023-07-21' },
});
const TILLAMOOK = rule();

describe('the fixtures', () => {
  it('have the lists the hosted project had, so look-alikes share a list exactly', () => {
    for (const product of Object.values(P) as Fixture[]) {
      if (product.list)
        expect(labelFingerprint(product.list), product.barcode).toBe(product.fingerprint);
    }
  });
});

describe('productBrands', () => {
  it('reads USDA’s brand, or its maker where it prints no brand', () => {
    expect(productBrands(P.asiago)).toEqual(['belgioioso']);
    expect(productBrands(P.storeCheddar)).toEqual(['tillamook']);
  });

  it('reads each of Open Food Facts’ brands only when we have none', () => {
    expect(productBrands(P.offParmesan)).toEqual(['bel gioioso', 'belgioioso']);
    expect(productBrands(P.offMozzarella)).toEqual(['belgioioso', 'mauro & gianni']);
    expect(productBrands({ ...P.jerky, off: { brands: 'Tillamook' } })).toEqual([
      'tillamook country smoker',
    ]);
    expect(productBrands({ barcode: '00012345678905' })).toEqual([]);
  });
});

describe('brandTakesIn', () => {
  it('takes in every product of the brand and its makers, whatever its list', () => {
    for (const p of [P.vegetarianParmesan, P.asiago, P.sharpProvolone]) {
      expect(brandTakesIn(BELGIOIOSO, p)).toEqual({ takenIn: true });
    }
    for (const p of [P.mediumAsiago, P.babySwiss, P.creamyHavarti]) {
      expect(brandTakesIn(SARGENTO, p)).toEqual({ takenIn: true });
    }
  });

  it('compares brand names exactly, after lower case and trimming', () => {
    expect(brandTakesIn(TILLAMOOK, P.jerky)).toEqual({ takenIn: false, why: 'brand' });
    const thomas = rule({ brandTexts: ["thomas'"], brandOwners: ['bimbo bakeries usa'] });
    const muffins = {
      barcode: '00048121102748',
      name: 'ENGLISH MUFFINS',
      brandOwner: 'Bimbo Bakeries USA',
    };
    expect(brandTakesIn(thomas, { ...muffins, brandName: " THOMAS' " })).toEqual({ takenIn: true });
    expect(brandTakesIn(thomas, { ...muffins, brandName: 'Thomas' })).toEqual({
      takenIn: false,
      why: 'brand',
    });
    expect(brandTakesIn(thomas, { ...muffins, brandName: 'THOMAS FARMS' })).toEqual({
      takenIn: false,
      why: 'brand',
    });
  });

  it('reads Open Food Facts’ brands one by one, only where USDA has none', () => {
    expect(brandTakesIn(BELGIOIOSO, P.offParmesan)).toEqual({ takenIn: true });
    expect(brandTakesIn(BELGIOIOSO, P.offMozzarella)).toEqual({ takenIn: true });
    // Neither of its brands is exactly "belgioioso".
    expect(brandTakesIn(BELGIOIOSO, P.offRicotta)).toEqual({ takenIn: false, why: 'brand' });
    expect(brandTakesIn(TILLAMOOK, { ...P.jerky, off: { brands: 'Tillamook' } })).toEqual({
      takenIn: false,
      why: 'brand',
    });
  });

  it('needs one of its makers where USDA names one', () => {
    expect(brandTakesIn(SKIPPY, P.hormelSpread)).toEqual({ takenIn: true });
    expect(brandTakesIn(SKIPPY, P.unileverSpread)).toEqual({ takenIn: false, why: 'maker' });
    // Taking in the other maker is the owner's choice.
    const both = {
      ...SKIPPY,
      brandOwners: [...SKIPPY.brandOwners, 'unilever bestfoods north america'],
    };
    expect(brandTakesIn(both, P.unileverSpread)).toEqual({ takenIn: true });
    // USDA names no maker for these.
    expect(brandTakesIn(TILLAMOOK, P.loaf8oz)).toEqual({ takenIn: true });
    expect(brandTakesIn(BELGIOIOSO, P.offParmesan)).toEqual({ takenIn: true });
    // Its brand is its maker's name, which isn't one of the rule's makers.
    const elsewhere = { ...P.storeCheddar, barcode: '00072830006026' };
    expect(brandTakesIn(rule({ brandTexts: ['tillamook'] }), elsewhere)).toEqual({
      takenIn: false,
      why: 'maker',
    });
  });

  it('refuses a barcode stores reuse, whatever the brand and maker', () => {
    const anyTillamook = rule({
      brandOwners: ['tillamook county creamery association', 'tillamook'],
    });
    expect(brandTakesIn(anyTillamook, P.storeCheddar)).toEqual({
      takenIn: false,
      why: 'store_barcode',
    });
  });

  it('keeps to its market', () => {
    expect(brandTakesIn(TILLAMOOK, { ...P.sharpCheddar, market: 'CA' })).toEqual({
      takenIn: false,
      why: 'market',
    });
    expect(brandTakesIn(rule({ market: 'CA' }), P.sharpCheddar)).toEqual({
      takenIn: false,
      why: 'market',
    });
  });

  it('refuses an exception: its barcode, or every word of it in the product’s name', () => {
    const left = { barcode: P.asiago.barcode };
    expect(brandTakesIn({ ...BELGIOIOSO, exceptions: [left] }, P.asiago)).toEqual({
      takenIn: false,
      why: 'exception',
      exception: left,
    });
    expect(brandTakesIn({ ...BELGIOIOSO, exceptions: [left] }, P.sharpProvolone)).toEqual({
      takenIn: true,
    });

    const thickCut = { words: 'Thick-cut farmstyle' };
    const withWords = { ...TILLAMOOK, exceptions: [thickCut] };
    expect(brandTakesIn(withWords, P.thickCut)).toEqual({
      takenIn: false,
      why: 'exception',
      exception: thickCut,
    });
    expect(brandTakesIn(withWords, P.sharpCheddar)).toEqual({ takenIn: true });
    // Every word, not some.
    const partly = { ...TILLAMOOK, exceptions: [{ words: 'Farmstyle Reserve' }] };
    expect(brandTakesIn(partly, P.thickCut)).toEqual({ takenIn: true });
    // In Open Food Facts' name too, with apostrophes and accents as in the name.
    const reserve = { ...BELGIOIOSO, exceptions: [{ words: "Maker's Réserve" }] };
    const offReserve = {
      ...P.offParmesan,
      off: { ...P.offParmesan.off, name: 'Makers Reserve Parmesan' },
    };
    expect(brandTakesIn(reserve, offReserve)).toMatchObject({ takenIn: false, why: 'exception' });
  });
});

describe('isStoreBarcode', () => {
  it('finds UPCs starting with 2 or 4, and EANs starting with 20 to 29', () => {
    expect(isStoreBarcode('00218063407661')).toBe(true);
    expect(isStoreBarcode('00412345678904')).toBe(true);
    expect(isStoreBarcode('02012345678903')).toBe(true);
    expect(isStoreBarcode('02912345678902')).toBe(true);
  });

  it('leaves brands’ own barcodes', () => {
    for (const barcode of [
      '00031142520101',
      '00072830006026',
      '03012345678906',
      '10031142520108',
    ]) {
      expect(isStoreBarcode(barcode)).toBe(false);
    }
  });
});

describe('nameWords', () => {
  it('reads a name as words, in any order, once each', () => {
    expect(nameWords('Peanut Butter Spread, Creamy, Creamy')).toEqual(
      nameWords('Creamy Peanut Butter Spread'),
    );
    expect(nameWords('Jalapeño Cheddar')).toEqual(new Set(['jalapeno', 'cheddar']));
  });

  it('leaves out the brand’s words', () => {
    expect(nameWords(P.plainJar.name, brandWords(SKIPPY))).toEqual(new Set(['peanut', 'butter']));
    const thomas = brandWords(rule({ brandTexts: ["thomas'"] }));
    expect(nameWords("THOMAS' ENGLISH MUFFINS", thomas)).toEqual(new Set(['english', 'muffins']));
    expect(nameWords('SKIPPY', brandWords(SKIPPY)).size).toBe(0);
  });

  it('leaves out package sizes', () => {
    const sizes = [
      '16 oz',
      '16.3 OZ.',
      '8oz',
      '.5 oz',
      '64 FL OZ',
      '8 fl. oz.',
      '12 ounce',
      '5 lbs',
      '4.16 lb',
      '2 pounds',
      '24ct',
      '12-count',
      '6 pack',
      '6 pk',
      '1 quart',
      '1 qt',
      '0.5gal',
      '1/2 gallon',
      '1 pint',
      '10 slices',
      '4 x 1.5 oz',
    ];
    for (const size of sizes) {
      expect(nameWords(`Sharp Cheddar, ${size}`), size).toEqual(new Set(['sharp', 'cheddar']));
    }
    expect(nameWords(P.loaf8oz.name, brandWords(TILLAMOOK))).toEqual(
      new Set(['sharp', 'cheddar', 'cheese', 'loaf']),
    );
  });

  it('keeps numbers that aren’t package sizes, so they tell products apart', () => {
    expect(nameWords('4 Cheese Mexican')).toEqual(new Set(['4', 'cheese', 'mexican']));
    expect(nameWords('100% Whole Wheat')).toEqual(new Set(['100', 'whole', 'wheat']));
    expect(nameWords('14-MONTH AGED PARMESAN')).toEqual(
      new Set(['14', 'month', 'aged', 'parmesan']),
    );
    expect(nameWords('Protein 10 g')).toEqual(new Set(['protein', '10', 'g']));
    expect(nameWords('Ozark Blend 2')).toEqual(new Set(['ozark', 'blend', '2']));
  });
});

describe('sameProduct', () => {
  it('finds another size of a member: the same name, maker and company prefix', () => {
    expect(sameProduct(TILLAMOOK, P.mediumCheddar32oz, P.mediumCheddar5lb)).toEqual({ same: true });
    expect(sameProduct(SARGENTO, P.swiss14, P.swiss10)).toEqual({ same: true });
  });

  it('tells BelGioioso’s Asiago and Sharp Provolone from its Vegetarian Parmesan, list and all', () => {
    for (const p of [P.asiago, P.sharpProvolone]) {
      expect(p.fingerprint).toBe(P.vegetarianParmesan.fingerprint);
      expect(sameProduct(BELGIOIOSO, P.vegetarianParmesan, p)).toEqual({
        same: false,
        why: 'name',
      });
    }
  });

  it('tells Sargento’s cheeses with its Medium Asiago’s list from it', () => {
    for (const p of [P.babySwiss, P.creamyHavarti, P.swiss14]) {
      expect(p.fingerprint).toBe(P.mediumAsiago.fingerprint);
      expect(sameProduct(SARGENTO, P.mediumAsiago, p)).toEqual({ same: false, why: 'name' });
    }
  });

  it('tells Unilever’s Skippy jar from Hormel’s, with the same list and name', () => {
    expect(P.unileverSpread.fingerprint).toBe(P.hormelSpread.fingerprint);
    expect(nameWords(P.unileverSpread.name, brandWords(SKIPPY))).toEqual(
      nameWords(P.hormelSpread.name, brandWords(SKIPPY)),
    );
    expect(sameProduct(SKIPPY, P.hormelSpread, P.unileverSpread)).toEqual({
      same: false,
      why: 'maker',
    });
    // Its barcode has Unilever's company prefix, whatever maker it named.
    const named = { ...P.unileverSpread, brandOwner: P.hormelSpread.brandOwner };
    expect(sameProduct(SKIPPY, P.hormelSpread, named)).toEqual({ same: false, why: 'prefix' });
  });

  it('sends Skippy’s “Peanut Butter” to the queue beside its covered “Creamy Peanut Butter”', () => {
    expect(P.plainJar.fingerprint).toBe(P.creamyJar.fingerprint);
    expect(sameProduct(SKIPPY, P.creamyJar, P.plainJar)).toEqual({ same: false, why: 'name' });
  });

  it('tells the Tillamook cheddar with a store’s barcode from the covered one with its name', () => {
    expect(P.storeCheddar.fingerprint).toBe(P.sharpCheddar.fingerprint);
    expect(nameWords(P.storeCheddar.name, brandWords(TILLAMOOK))).toEqual(
      nameWords(P.sharpCheddar.name, brandWords(TILLAMOOK)),
    );
    expect(sameProduct(TILLAMOOK, P.sharpCheddar, P.storeCheddar)).toEqual({
      same: false,
      why: 'maker',
    });
    expect(brandTakesIn(TILLAMOOK, P.storeCheddar)).toEqual({
      takenIn: false,
      why: 'store_barcode',
    });
  });

  it('needs USDA to name the maker of both', () => {
    expect(sameProduct(TILLAMOOK, P.loaf8oz, P.loaf32oz)).toEqual({ same: false, why: 'maker' });
  });

  it('needs a word besides the brand’s', () => {
    const jar = { ...P.hormelSpread, name: 'SKIPPY' };
    expect(
      sameProduct(SKIPPY, jar, { ...jar, barcode: '00037600110007', name: 'Skippy 16 oz' }),
    ).toEqual({
      same: false,
      why: 'name',
    });
    expect(sameProduct(SKIPPY, { ...P.hormelSpread, name: null }, P.hormelSpread)).toEqual({
      same: false,
      why: 'name',
    });
  });
});

describe('brandRuleProblems', () => {
  it('finds none in a sound brand rule', () => {
    expect(brandRuleProblems(SKIPPY, knowledgeBase)).toEqual([]);
    expect(brandRuleProblems(rule({ brandOwners: [], within: 'cheese' }), knowledgeBase)).toEqual(
      [],
    );
  });

  it('takes only a maker’s statement or a certification', () => {
    for (const kind of ['label_qualifier', 'community_report'] as const) {
      expect(
        brandRuleProblems(rule({ evidence: { kind, date: '2026-11-25' } }), knowledgeBase),
      ).toEqual(['Only a maker’s statement or a certification can make a brand rule.']);
    }
  });

  it('checks what it says against the ingredient database', () => {
    const wrong = rule({
      ingredient: 'zorblin',
      within: 'zorblax',
      comesFrom: ['moon'],
      evidence: { kind: 'certification', date: '2026-02-30' },
    });
    expect(brandRuleProblems(wrong, knowledgeBase)).toEqual([
      'Give the date of the evidence.',
      'Unknown ingredient "zorblin".',
      'Unknown ingredient "zorblax".',
      'Unknown source "moon".',
    ]);
    expect(brandRuleProblems(rule({ comesFrom: [] }), knowledgeBase)).toEqual([
      'Say where the ingredient comes from.',
    ]);
  });

  it('keeps its names and makers as products are compared with them', () => {
    expect(brandRuleProblems(rule({ brandTexts: [] }), knowledgeBase)).toEqual([
      'Pick at least one of the brand’s names.',
    ]);
    expect(
      brandRuleProblems(rule({ brandTexts: ['Tillamook', 'tillamook '] }), knowledgeBase),
    ).toEqual(['Brand names are kept in lower case, without spacing at either end.']);
    expect(brandRuleProblems(rule({ brandTexts: ['cabot', 'cabot'] }), knowledgeBase)).toEqual([
      'Brand names are listed once each.',
    ]);
    expect(
      brandRuleProblems(rule({ brandOwners: ['Hormel Foods Corporation'] }), knowledgeBase),
    ).toEqual(['Makers are kept in lower case, without spacing at either end.']);
  });

  it('checks its exceptions', () => {
    const wrong = rule({ exceptions: [{ barcode: '46100019979' }, { words: '--' }] });
    expect(brandRuleProblems(wrong, knowledgeBase)).toEqual([
      'An exception’s barcode “46100019979” isn’t a stored barcode.',
      'An exception’s words have no letter or digit.',
    ]);
  });
});
