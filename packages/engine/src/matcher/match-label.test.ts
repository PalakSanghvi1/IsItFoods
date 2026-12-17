import { describe, expect, it } from 'vitest';
import { parseLabel } from '../parser/parse-label';
import { matchLabel, type MatchedIngredient } from './match-label';
import { phraseKey } from './normalize';

const match = (text: string) => matchLabel(parseLabel(text)).ingredients;
const first = (text: string) => match(text)[0]!;
const last = (text: string) => match(text).at(-1)!;
const ids = (item: MatchedIngredient) => item.matches.map((m) => m.ingredientId);
/** The first match's "may come from" list, after qualifiers. */
const mayComeFrom = (text: string) => first(text).matches[0]!.mayComeFrom;

/** "text: status ids", with children indented underneath. */
function summary(items: MatchedIngredient[], indent = ''): string[] {
  return items.flatMap((i) => [
    `${indent}${i.text}: ${[i.status, ...ids(i)].join(' ')}`,
    ...summary(i.children, `${indent}  `),
  ]);
}

describe('matchLabel: the longest spelling wins', () => {
  it('"cocoa butter" isn\'t butter', () => {
    expect(ids(first('Cocoa Butter'))).toEqual(['plant_butters']);
    expect(ids(first('Peanut Butter'))).toEqual(['plant_butters']);
    expect(ids(first('Butter'))).toEqual(['butter']);
  });

  it('"eggplant" isn\'t egg', () => {
    expect(ids(first('Eggplant'))).toEqual(['eggplant']);
    expect(ids(first('Eggs'))).toEqual(['egg_derivatives']);
  });

  it('"microbial enzymes" isn\'t "enzymes"', () => {
    const microbial = first('Microbial Enzymes').matches[0]!;
    expect(microbial.ingredientId).toBe('microbial_enzymes');
    expect(microbial.alwaysContains).toEqual(['fermentation_additive']);
    expect(microbial.mayComeFrom).toEqual([]);
    expect(mayComeFrom('Enzymes')).toEqual(['slaughter', 'fermentation_additive', 'plant']);
  });

  it('"beet sugar" isn\'t beet, and "organic cane sugar" isn\'t plain cane sugar', () => {
    expect(ids(first('Beet Sugar'))).toEqual(['beet_sugar']);
    expect(ids(first('Organic Cane Sugar'))).toEqual(['unrefined_cane']);
    expect(ids(first('Cane Sugar'))).toEqual(['cane_sugar']);
  });

  it('matches whole words only', () => {
    expect(ids(first('Buttermilk'))).toEqual(['cultured_dairy']);
    expect(ids(first('Butternut Squash'))).toEqual(['vegetables']);
    expect(ids(first('Honeydew'))).toEqual(['fruits']);
  });

  it('reads "R/S" as roasted and salted', () => {
    for (const [text, id] of [
      ['R/S Peanuts', 'legumes'],
      ['Cashews R/S', 'nuts'],
      ['r/s almonds', 'nuts'],
    ]) {
      expect(first(text!).status, text).toBe('matched');
      expect(ids(first(text!)), text).toEqual([id]);
    }
  });

  it('lets a longer descriptor win over a spelling inside it', () => {
    expect(ids(first('Lactose Free Milk'))).toEqual(['milk_derivatives']);
    expect(first('Flavor Enhancer').matches).toEqual([]);
  });

  it('finds every ingredient in a name', () => {
    expect(ids(first('Onion and Garlic Powder'))).toEqual(['onion_garlic', 'onion_garlic']);
    expect(first('Onion and Garlic Powder').status).toBe('matched');
  });
});

describe('matchLabel: qualifiers settle a source', () => {
  it('reads a qualifier in front of the ingredient', () => {
    const soy = first('Soy Lecithin').matches[0]!;
    expect(soy.mayComeFrom).toEqual(['plant']);
    expect(soy.qualifiers).toEqual([{ text: 'Soy', ids: ['named_plant'], narrowed: true }]);
    expect(mayComeFrom('Vegetable Mono- and Diglycerides')).toEqual(['plant']);
    expect(mayComeFrom('Animal Glycerin')).toEqual(['slaughter']);
  });

  it('reads a qualifier after "from"', () => {
    expect(mayComeFrom('Lecithin from Sunflower')).toEqual(['plant']);
  });

  it('reads a parenthetical that only describes its parent', () => {
    const lecithin = first('Lecithin (Soy)');
    expect(lecithin.matches[0]!.mayComeFrom).toEqual(['plant']);
    expect(lecithin.children.map((c) => c.status)).toEqual(['qualifier']);
    expect(mayComeFrom('Enzymes (Microbial)')).toEqual(['fermentation_additive']);
    expect(mayComeFrom('Mono and Diglycerides (Vegetable Source)')).toEqual(['plant']);
    expect(mayComeFrom('DHA (from Algal Oil)')).toEqual(['fermentation_additive']);
    expect(mayComeFrom('Vitamin D3 (from Lichen)')).toEqual(['plant']);
  });

  it('reads a qualifier inside a spelling', () => {
    expect(ids(first('Modified Corn Starch'))).toEqual(['modified_starch']);
    expect(mayComeFrom('Modified Corn Starch')).toEqual(['plant']);
    expect(mayComeFrom('Hydrolyzed Soy Protein')).toEqual(['plant']);
  });

  it('reads qualifiers joined by "and" or "or" as one of them', () => {
    const either = first('Microbial or Vegetable Enzymes').matches[0]!;
    expect(either.qualifiers).toEqual([
      { text: 'Microbial / Vegetable', ids: ['microbial', 'plant'], narrowed: true },
    ]);
    expect(either.mayComeFrom).toEqual(['fermentation_additive', 'plant']);
    expect(mayComeFrom('Lecithin (Soy, Sunflower)')).toEqual(['plant']);
    const both = first('Animal and Vegetable Shortening').matches[0]!;
    expect(both.mayComeFrom).toEqual(['plant', 'slaughter']);
    expect(both.qualifiers[0]!.narrowed).toBe(false);
  });

  it("doesn't let a plant's name rule out bone char or an alcohol carrier", () => {
    expect(mayComeFrom('Rice Sugar')).toEqual(['plant', 'processing_aid']);
    expect(mayComeFrom('Olive Extract')).toEqual(['plant', 'alcohol_trace']);
  });

  it('applies qualifiers only where they mean something', () => {
    expect(mayComeFrom('Organic Powdered Sugar')).toEqual(['plant', 'beet_sugar']);
    expect(mayComeFrom('Sugar (Cane)')).toEqual(['plant', 'processing_aid']);
    expect(mayComeFrom('Ginger (Dried)')).toEqual(['anantkay_dried']);
    const whey = first('Organic Whey').matches[0]!;
    expect(whey.mayComeFrom).toEqual(['rennet_byproduct', 'fermentation_additive']);
    expect(whey.qualifiers[0]!.narrowed).toBe(false);
  });

  it('never narrows a mixture: "(soy)" after natural flavor is an allergen note', () => {
    const flavor = first('Natural Flavor (Soy)').matches[0]!;
    expect(flavor.mayComeFrom).toContain('slaughter');
    expect(flavor.qualifiers).toEqual([{ text: 'Soy', ids: ['named_plant'], narrowed: false }]);
    expect(mayComeFrom('Vegetable Seasoning')).toContain('slaughter');
  });

  it('never reaches past an unrecognized word', () => {
    const item = first('Vegetable Zzyzx Lecithin');
    expect(item.matches[0]!.mayComeFrom).toEqual(['plant', 'egg']);
    expect(item.status).toBe('partial');
  });

  it('ignores a qualifier that contradicts the ingredient, and says so', () => {
    const butter = first('Vegan Butter');
    expect(butter.matches[0]!.alwaysContains).toEqual(['dairy', 'butter']);
    expect(butter.warnings).toEqual(['"Vegan" contradicts Butter, so it was ignored']);
  });

  it('reads words that rule each other out as one of them', () => {
    const either = ['slaughter', 'fermentation_additive'];
    for (const text of [
      'Enzymes (Microbial/Animal)',
      'Enzymes (Animal - Microbial)',
      'Salt Enzymes (Microbial/Animal)',
    ]) {
      const enzymes = last(text).matches.at(-1)!;
      expect([text, [...enzymes.mayComeFrom].sort()]).toEqual([text, [...either].sort()]);
      expect(enzymes.qualifiers.every((q) => q.narrowed)).toBe(true);
    }
    const open = first('Enzymes (Non-Animal Animal)').matches[0]!;
    expect(open.mayComeFrom).toContain('slaughter');
    expect(open.qualifiers.map((q) => q.narrowed)).toEqual([false, false]);
    expect(mayComeFrom('Enzymes (Vegetable Animal Microbial)')).toContain('slaughter');
  });

  it('doesn\'t let "animal" disappear when the spelling says otherwise', () => {
    const item = first('Microbial/Animal Enzymes');
    expect(ids(item)).toEqual(['microbial_enzymes']);
    expect(item.status).toBe('partial');
    expect(item.unrecognized).toEqual(['Animal']);
  });

  it('lets a parenthetical complete a spelling', () => {
    const sugar = first('Sugar (Beet)');
    expect(ids(sugar)).toEqual(['beet_sugar']);
    expect(sugar.children.map((c) => c.status)).toEqual(['qualifier']);
  });

  it('leaves options split from the name as options', () => {
    const item = first('Lard and/or Soybean Oil');
    expect(summary([item])).toEqual([
      'Lard and/or Soybean Oil: matched animal_fats soy',
      '  Lard: matched animal_fats',
      '  Soybean Oil: matched soy',
    ]);
  });

  it('only reads a parenthetical as a qualifier when every one of them describes the parent', () => {
    expect(summary(match('Soy Sauce (Water, Wheat, Soybeans, Salt)'))).toEqual([
      'Soy Sauce: matched soy_sauce_miso',
      '  Water: matched water',
      '  Wheat: matched wheat',
      '  Soybeans: matched soy',
      '  Salt: matched salt',
    ]);
  });
});

// As on a label in USDA's data, where a comma went missing.
describe('matchLabel: a source after a name with several ingredients', () => {
  const sources = (text: string) =>
    match(text)
      .flatMap((i) => i.matches)
      .map((m) => [m.ingredientId, m.qualifiers.some((q) => q.narrowed)]);

  it('describes the ingredient right before it', () => {
    for (const [text, before] of [
      ['Salt Enzymes (Non-Animal)', 'salt'],
      // Cheese can describe what follows, so this stays one name.
      ['Cheddar Cheese Enzymes (Non-Animal)', 'cheese'],
    ] as const) {
      expect(sources(text)).toEqual([
        [before, false],
        ['enzymes', true],
      ]);
      const enzymes = last(text);
      expect(enzymes.matches.at(-1)!.mayComeFrom).toEqual(['fermentation_additive', 'plant']);
      expect(enzymes.children.map((c) => c.status)).toEqual(['qualifier']);
    }
    expect(sources('Salt Enzymes (Microbial or Vegetable)').at(-1)).toEqual(['enzymes', true]);
  });

  it('never settles the others in the name', () => {
    const [flavors, enzymes] = match('Natural Flavors Enzymes (Non-Animal)').flatMap(
      (i) => i.matches,
    );
    expect(flavors!.mayComeFrom).toContain('slaughter');
    expect(flavors!.qualifiers).toEqual([]);
    expect(enzymes!.mayComeFrom).not.toContain('slaughter');
  });

  it("stays unrecognized when it says nothing about the last one's source", () => {
    for (const text of [
      // Salt has no source to settle, so it could be about the enzymes.
      'Enzymes Salt (Non-Animal)',
      // Whey always has milk, so "vegetable" isn't about the whey.
      'Enzymes Whey (Vegetable)',
      // A mixture is never narrowed.
      'Enzymes Natural Flavor (Vegetable)',
      // It leaves every source open.
      'Salt Enzymes (Microbial and Animal and Vegetable)',
      'Salt Enzymes Zzyzx (Non-Animal)',
    ]) {
      const item = last(text);
      expect([text, item.children.map((c) => c.status)]).toEqual([text, ['unknown']]);
      expect([text, sources(text).some(([, narrowed]) => narrowed)]).toEqual([text, false]);
    }
  });

  it("doesn't describe the last one when the name goes on after it", () => {
    for (const text of [
      'Glycerin (Vegetable) Enzymes',
      'Lactic Acid (Non-Animal) Enzymes',
      'Glycerin (Non-Animal) and Enzymes',
      'Lactic Acid (Non-Animal) Salt Enzymes',
    ]) {
      const item = first(text);
      expect([text, item.children.map((c) => c.status)]).toEqual([text, ['unknown']]);
      expect(item.matches.at(-1)!.mayComeFrom).toContain('slaughter');
    }
    // With one ingredient in the name there's nothing else it could be about.
    expect(first('Enzymes (Non-Animal) Added').matches[0]!.mayComeFrom).not.toContain('slaughter');
  });

  it('keeps a plant that could be a sub-ingredient an ingredient', () => {
    const item = first('Vegetable Oil Corn Starch (Palm)');
    expect(item.children.map((c) => c.status)).toEqual(['matched']);
  });
});

describe('matchLabel: a missing comma', () => {
  const names = (text: string) => match(text).map((i) => i.text);

  it('reads two complete names in a row as two ingredients', () => {
    expect(summary(match('Vinegar, SALT ENZYMES (NON-ANIMAL).'))).toEqual([
      'Vinegar: matched vinegar',
      'SALT: matched salt',
      'ENZYMES: matched enzymes',
      '  NON-ANIMAL: qualifier',
    ]);
    expect(summary(match('Cheddar (Milk, Cheese Cultures Salt  Enzymes)'))).toEqual([
      'Cheddar: matched cheese',
      '  Milk: matched milk_derivatives',
      '  Cheese Cultures: matched cultures',
      '  Salt: matched salt',
      '  Enzymes: matched enzymes',
    ]);
    expect(names('Niacin Reduced Iron Thiamine Mononitrate Riboflavin Folic Acid')).toEqual([
      'Niacin',
      'Reduced Iron',
      'Thiamine Mononitrate',
      'Riboflavin',
      'Folic Acid',
    ]);
  });

  it('keeps the words that describe an ingredient with it', () => {
    expect(names('Sea Salt Microbial Enzymes')).toEqual(['Sea Salt', 'Microbial Enzymes']);
    expect(names('Salt Soy Lecithin Natural Flavor')).toEqual([
      'Salt',
      'Soy Lecithin',
      'Natural Flavor',
    ]);
    expect(names('Garlic Salt Enzymes')).toEqual(['Garlic Salt', 'Enzymes']);
  });

  it('keeps names that only look like two ingredients whole', () => {
    for (const text of [
      'Garlic Salt',
      'Sea Salt Caramel',
      'Salt Water',
      'Corn Sugar Vinegar',
      'Salt Spice Blend',
      'Rennet Enzymes',
      'Rennet Casein',
      'Lactase Enzyme',
      'Wheat Flour',
      'Sodium Bicarbonate',
      // Something else joins them.
      'Salt and Enzymes',
      'Salt/Enzymes',
      'Salt-Enzymes',
      // Not read in full, so nothing is certain about it.
      'Salt Enzymes Zzyzx',
      // It has a list of its own, which could be about more than the last one.
      'Salt Spices (Paprika, Onion)',
    ]) {
      expect(names(text)).toEqual([text.replace(/ \(.*/, '')]);
    }
  });

  it('never makes one option two', () => {
    const oneOf = first('Vegetable Oil (One or More of: Salt Enzymes, Sugar)');
    expect(oneOf.childrenAreAlternatives).toBe(true);
    expect(oneOf.children.map((c) => c.text)).toEqual(['Salt Enzymes', 'Sugar']);
    expect(first('Salt Enzymes or Sugar').children.map((c) => c.text)).toEqual([
      'Salt Enzymes',
      'Sugar',
    ]);
  });
});

describe('matchLabel: plant names that are also qualifiers', () => {
  it('reads a plant name on its own as the plant', () => {
    expect(ids(first('Corn'))).toEqual(['corn']);
    expect(ids(first('Soybean Oil'))).toEqual(['soy']);
  });

  it('reads a plant name right before an ingredient as a qualifier', () => {
    const item = first('Corn Maltodextrin');
    expect(ids(item)).toEqual(['maltodextrin']);
    expect(item.matches[0]!.qualifiers).toEqual([
      { text: 'Corn', ids: ['named_plant'], narrowed: true },
    ]);
    expect(mayComeFrom('Lecithin from Soybeans')).toEqual(['plant']);
  });

  it('keeps it an ingredient when the next one has nothing to narrow', () => {
    expect(ids(first('Coconut Water'))).toEqual(['coconut', 'water']);
    expect(ids(first('Rice Wine'))).toEqual(['rice', 'alcohol_forms']);
  });

  it("doesn't reach across other words, as when a comma is missing", () => {
    const item = first('Soybean Oil Sugar');
    expect(ids(item)).toEqual(['soy', 'sugar']);
    expect(item.matches[1]!.mayComeFrom).toEqual(['plant', 'beet_sugar', 'processing_aid']);
  });
});

describe('matchLabel: E-numbers', () => {
  it('treats E471, E 471, E-471, INS 471 and (471) as the same', () => {
    for (const text of ['E471', 'E 471', 'E-471', 'INS 471', 'ins471']) {
      expect(ids(first(text))).toEqual(['mono_diglycerides']);
    }
    expect(summary(match('Emulsifiers (471, E322)'))).toEqual([
      'Emulsifiers: unknown',
      '  471: matched mono_diglycerides',
      '  E322: matched lecithin',
    ]);
  });

  it('reads several bare numbers joined by "&", as Indian labels write them', () => {
    expect(summary(match('Thickeners (508 & 412)'))).toEqual([
      'Thickeners: unknown',
      '  508 & 412: matched mineral_salts plant_gums',
    ]);
  });
});

// Words common on Indian packs, from the Open Food Facts export (build plan step 4.8e).
describe('matchLabel: Indian label words', () => {
  /** Every phrase must match fully, to exactly these entries. */
  const expectAll = (cases: Record<string, string[]>) => {
    for (const [text, expected] of Object.entries(cases)) {
      const item = first(text);
      expect({ text, status: item.status, ids: ids(item) }).toEqual({
        text,
        status: 'matched',
        ids: expected,
      });
    }
  };

  it('reads oils and fats, keeping vegetable ghee apart from dairy ghee', () => {
    expectAll({
      Palmolein: ['oil_crops'],
      'Refined Palmolein Oil': ['oil_crops'],
      'Edible Vegetable Oil': ['vegetable_oil'],
      'Cotton Seed Oil': ['oil_crops'],
      'Kachi Ghani Mustard Oil': ['oil_crops'],
      'Refined Soyabean Oil': ['soy'],
      Vanaspati: ['vegetable_oil'],
      'Vegetable Ghee': ['vegetable_oil'],
      'Desi Ghee': ['milk_derivatives'],
      'Fractionated Fat': ['fat_unspecified'],
    });
    expect(mayComeFrom('Palm Fat')).toEqual(['plant']);
  });

  it('reads pulses, flours and grains by their Indian names', () => {
    expectAll({
      Besan: ['legumes'],
      'Bengal Gram Flour': ['legumes', 'flour'],
      'Black gram splits': ['legumes'],
      'Urad Dal': ['legumes', 'legumes'],
      'Moth Dal Flour': ['legumes', 'flour'],
      Atta: ['wheat'],
      Sooji: ['wheat'],
      Jowar: ['other_grains'],
      'Ragi Flour': ['other_grains', 'flour'],
      'Finger Millet': ['other_grains'],
      Poha: ['rice'],
      'Puffed Rice': ['rice'],
      Makhana: ['seeds'],
    });
  });

  it('reads spices, herbs and roots, with curry leaves as leaves and not curry powder', () => {
    expectAll({
      'Curry Leaves': ['herbs'],
      Jeera: ['spices_single'],
      'Cummin Seed': ['spices_single'],
      'Carom Seeds': ['spices_single'],
      'Compounded Asafoetida': ['asafoetida_compounded'],
      Asafetida: ['spices_single'],
      'Kasuri Methi': ['herbs'],
      'Amchur Powder': ['fruits'],
      Kalonji: ['seeds'],
      Haldi: ['turmeric'],
      Saunth: ['ginger_dried'],
      Lahsun: ['onion_garlic'],
      Aloo: ['potato'],
      'Rock Salt': ['salt'],
      'Edible Common Salt': ['salt'],
      'lodised Salt': ['salt'],
      Khoya: ['milk_derivatives'],
      'Double Toned Milk': ['milk_derivatives'],
    });
  });

  // Decided 2026-11-22.
  it('reads "chilli powder" as plain chilli, and US "chili powder" as a blend', () => {
    expectAll({
      'Red Chilli Powder': ['peppers'],
      'Red Chilly Powder': ['peppers'],
      'Green Chillies': ['peppers'],
      'Chili Powder': ['chili_powder'],
      'Chile Powder': ['chili_powder'],
      'Chilli Powder Blend': ['chili_powder'],
    });
  });

  it('reads Indian spice blends, which may contain onion and garlic', () => {
    expectAll({
      'Spices & Condiments': ['spice_blends_india'],
      Condiments: ['spice_blends_india'],
      'Garam Masala': ['spice_blends_india'],
      'Mixed Spices': ['spices'],
    });
    expect(mayComeFrom('Chaat Masala')).toEqual(['plant', 'anantkay', 'anantkay_dried']);
  });

  it('reads the INS numbers Indian labels use, as the same entry as the E-number', () => {
    expectAll({
      'INS 223': ['mineral_salts'],
      'INS 160c': ['peppers'],
      'INS 122': ['synthetic_colors'],
      'INS 307b': ['vitamin_e'],
      'INS 477': ['mono_diglyceride_esters'],
      'INS 900a': ['preservatives_synthetic'],
      'INS 1100': ['enzymes'],
      'INS 1104': ['lipase'],
      'INS 442': ['ammonium_phosphatides'],
      'INS 500ii': ['mineral_salts'],
    });
    expect(summary(match('Improver (1100 & 1101)'))).toEqual([
      'Improver: matched dough_conditioner',
      '  1100 & 1101: matched enzymes enzymes',
    ]);
  });

  it('reads Indian label terms for flavors and preservatives', () => {
    expectAll({
      'Nature Identical and Artificial Flavouring Substances': [
        'artificial_flavors',
        'artificial_flavors',
      ],
      'Permitted Class II Preservatives': ['class_ii_preservatives'],
      Sago: ['sago'],
      Vitamins: ['vitamins_unspecified'],
    });
  });
});

describe('matchLabel: spellings', () => {
  it('matches plurals, British spellings, accents, apostrophes and capitals', () => {
    expect(ids(first('Natural Flavours'))).toEqual(['natural_flavors']);
    expect(ids(first('Diglyceride'))).toEqual(['mono_diglycerides']);
    expect(ids(first('Hydrolysed Protein'))).toEqual(['hydrolyzed_protein']);
    expect(ids(first('Yoghurt Powder'))).toEqual(['cultured_dairy']);
    expect(ids(first('Baker’s Yeast'))).toEqual(['yeast']);
    expect(ids(first('Fig Purée'))).toEqual(['figs']);
    expect(ids(first('MONO & DIGLYCERIDES'))).toEqual(['mono_diglycerides']);
  });

  it('reads dotted abbreviations and common misspellings', () => {
    expect(ids(first('M.S.G.'))).toEqual(['fermentation_additives']);
    expect(ids(first('B.H.T.'))).toEqual(['preservatives_synthetic']);
    expect(first('Paprika Oleoreson (Color)').status).toBe('matched');
  });

  it('ignores trademark marks, which Unicode would otherwise spell out as letters', () => {
    expect(first('Organic Protein Blend™ (Pea Protein)').unrecognized).toEqual([]);
  });

  it('normalizes phrases the same way on both sides', () => {
    expect(phraseKey('Mono- & Diglycerides')).toBe(phraseKey('mono and diglyceride'));
    expect(phraseKey('Berries')).toBe(phraseKey('berry'));
    expect(phraseKey('Cookies')).toBe(phraseKey('cookie'));
    expect(phraseKey('Potatoes')).toBe(phraseKey('potato'));
    expect(phraseKey('E-471')).toBe('e471');
  });
});

describe('matchLabel: unknown and partial', () => {
  it("marks anything that isn't in the database as unknown", () => {
    expect(first('Sriracha')).toMatchObject({
      status: 'unknown',
      matches: [],
      unrecognized: ['Sriracha'],
    });
  });

  it('marks a match with leftover words as partial', () => {
    expect(first('Cheese Gravy')).toMatchObject({ status: 'partial', unrecognized: ['Gravy'] });
    expect(ids(first('Cheese Gravy'))).toEqual(['cheese']);
  });

  it('reads "flavor" as a flavoring, so a butter flavor isn\'t plain butter', () => {
    expect(ids(first('Butter Flavor'))).toEqual(['butter', 'natural_flavors']);
  });

  it("doesn't let descriptors or stray numbers get in the way", () => {
    expect(first('Dried Whey').status).toBe('matched');
    expect(first('Natural Cheddar Cheese').status).toBe('matched');
    expect(ids(first('Partially Hydrogenated Soybean Oil'))).toEqual(['soy']);
    expect(first('Sour Cherry Juice 10%').status).toBe('matched');
  });
});

describe('matchLabel: section headers', () => {
  it('reads the items under a header as a list, not as notes on it', () => {
    // In "noodles (wheat)", the wheat would only describe the noodles.
    const header = first('Noodles: Wheat');
    expect(header).toMatchObject({ section: true, status: 'matched' });
    expect(summary(header.children)).toEqual(['Wheat: matched wheat']);
    expect(first('Vitamins and Minerals: Iron').status).toBe('section');
  });

  it('reads words like "sauce" in a header as part of the product, unless they name more', () => {
    expect(first('Sauce Ingredients: Water').status).toBe('section');
    expect(ids(first('Soy Sauce: Water, Soybeans, Salt'))).toEqual(['soy_sauce_miso']);
  });
});

describe('matchLabel: dairy product solids, and a sauce mix', () => {
  it('knows both names, with what is around them', () => {
    expect(ids(first('Dairy Product Solids'))).toEqual(['dairy_product_solids']);
    expect(first('Dairy Product Solids').status).toBe('matched');
    expect(ids(first('Sauce Mix'))).toEqual(['sauce']);
    expect(first('Cheese Sauce Mix')).toMatchObject({ status: 'matched' });
    expect(ids(first('Cheese Sauce Mix'))).toEqual(['cheese', 'sauce']);
    expect(first('Cheese Sauce Mix (Whey, Salt)').status).toBe('matched');
  });

  it('doesn’t take "mix" for nothing on other names', () => {
    expect(first('Nut Mix').status).toBe('partial');
    expect(first('Mix').status).toBe('unknown');
    expect(first('Zorblin Sauce Mix').status).toBe('partial');
  });
});

describe('matchLabel: a whole label', () => {
  it('matches the Cheddar Crackers example from the mockup', () => {
    const label = matchLabel(
      parseLabel(
        'Enriched wheat flour (wheat flour, niacin), vegetable oil (soybean, palm), ' +
          'cheese (milk, cultures, salt, enzymes), salt, whey, onion powder, natural flavors, ' +
          'paprika, yeast, annatto (color). Contains: Wheat, Milk.',
      ),
    );
    expect(summary(label.ingredients)).toEqual([
      'Enriched wheat flour: matched wheat flour',
      '  wheat flour: matched wheat flour',
      '  niacin: matched b_vitamins',
      'vegetable oil: matched vegetable_oil',
      '  soybean: qualifier',
      '  palm: qualifier',
      'cheese: matched cheese',
      '  milk: matched milk_derivatives',
      '  cultures: matched cultures',
      '  salt: matched salt',
      '  enzymes: matched enzymes',
      'salt: matched salt',
      'whey: matched whey',
      'onion powder: matched onion_garlic',
      'natural flavors: matched natural_flavors',
      'paprika: matched peppers',
      'yeast: matched yeast',
      'annatto: matched annatto',
    ]);
    expect(label.ingredients.at(-1)?.purpose).toBe('color');
    expect(label.contains).toEqual(['Wheat', 'Milk']);
  });

  it('works with any knowledge base', () => {
    const kb = {
      categories: [{ id: 'plant', label: 'Plants' }],
      diets: [],
      groups: [{ id: 'misc', label: 'Misc' }],
      ingredients: [
        { id: 'salt', name: 'Salt', group: 'misc', aliases: ['salt'], alwaysContains: ['plant'] },
      ],
      qualifiers: [],
      descriptors: ['sea'],
    };
    expect(matchLabel(parseLabel('Sea Salt, Water'), kb).ingredients.map((i) => i.status)).toEqual([
      'matched',
      'unknown',
    ]);
  });
});
