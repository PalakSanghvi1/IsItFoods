import { describe, expect, it } from 'vitest';
import {
  KNOWLEDGE_BASE_SCHEMA_VERSION,
  knowledgeBase,
  knowledgeBaseFileVersions,
  validateKnowledgeBase,
} from './index';
import type { KnowledgeBase } from './types';

describe('bundled knowledge base', () => {
  it('is valid', () => {
    expect(validateKnowledgeBase(knowledgeBase)).toEqual([]);
  });

  it('uses the current schema version in every file', () => {
    for (const version of Object.values(knowledgeBaseFileVersions)) {
      expect(version).toBe(KNOWLEDGE_BASE_SCHEMA_VERSION);
    }
  });

  it('has the starter contents', () => {
    expect(knowledgeBase.categories).toHaveLength(23);
    expect(knowledgeBase.diets.map((d) => d.id)).toEqual(['vegetarian', 'vegan', 'jain']);
    expect(knowledgeBase.ingredients).toHaveLength(194);
    const aliases = new Set(
      knowledgeBase.ingredients.flatMap((i) => i.aliases.map((a) => a.toLowerCase())),
    );
    expect(aliases.size).toBe(2338);
    expect(knowledgeBase.qualifiers).toHaveLength(12);
    expect(knowledgeBase.ingredients.filter((i) => i.composite)).toHaveLength(35);
    expect(knowledgeBase.ingredients.filter((i) => i.mixture).map((i) => i.id)).toEqual([
      'natural_flavors',
      'spices',
      'seasoning',
      'glaze',
      'natural_color',
      'dough_conditioner',
      'gum_base',
      'class_ii_preservatives',
      'curry_powder',
      'spice_blends_india',
      'asafoetida_compounded',
      'milk_chocolate',
      'artificial_flavors',
      'caramel',
      'vitamins_unspecified',
      'pasta',
      'chili_powder',
      'prepared_mustard',
      'sweet_chocolate',
      'sauce',
      'base',
      'bread',
      'filled_pasta',
      'refried_beans',
      'coating',
    ]);
  });
});

// The defaults decided in docs/diet-definitions.md ("Decisions made"). A change here is a product
// decision, not a refactor.
describe('decided diet defaults', () => {
  const defaults = (dietId: string, preset: string) => {
    const diet = knowledgeBase.diets.find((d) => d.id === dietId);
    if (!diet) throw new Error(`no diet ${dietId}`);
    return Object.fromEntries(diet.settings.map((s) => [s.id, s.defaults[preset]]));
  };

  it('vegetarian avoids eggs and rennet by-products, but not processing aids', () => {
    expect(defaults('vegetarian', 'default')).toEqual({
      veg_avoid_eggs: true,
      veg_avoid_rennet_byproducts: true,
      veg_avoid_processing_aids: false,
    });
  });

  it('vegan avoids processing aids and lanolin', () => {
    expect(defaults('vegan', 'default')).toEqual({
      vegan_avoid_processing_aids: true,
      vegan_avoid_lanolin: true,
    });
  });

  it('Jain Standard matches the decided defaults', () => {
    expect(defaults('jain', 'standard')).toEqual({
      jain_avoid_honey: true,
      jain_avoid_rennet_byproducts: true,
      jain_avoid_beet_sugar: false,
      jain_avoid_trace_alcohol: false,
      jain_avoid_lanolin: false,
      jain_avoid_processing_aids: true,
      jain_avoid_dried_roots: true,
      jain_avoid_yeast_fermented: false,
      jain_avoid_cultured: false,
      jain_avoid_butter: false,
      jain_avoid_many_seeded: false,
      jain_avoid_cereal_grasses: false,
      jain_avoid_fermentation_additives: false,
    });
  });

  it('Jain Strict avoids everything except fermentation-made additives and added cultures', () => {
    const strict = defaults('jain', 'strict');
    const allowed = ['jain_avoid_fermentation_additives', 'jain_avoid_cultured'];
    for (const id of allowed) expect(strict[id]).toBe(false);
    const others = Object.entries(strict).filter(([id]) => !allowed.includes(id));
    expect(others.every(([, on]) => on === true)).toBe(true);
  });
});

// The judgement calls decided in docs/diet-definitions.md ("Decisions made", 2026-10-30).
describe('decided ingredient facts', () => {
  const ingredient = (id: string) => {
    const ing = knowledgeBase.ingredients.find((i) => i.id === id);
    if (!ing) throw new Error(`no ingredient ${id}`);
    return ing;
  };

  it('malt is a plain grain, not a sprout', () => {
    expect(ingredient('malt').alwaysContains).toEqual(['plant']);
  });

  it('added cultures are their own category, apart from long or natural fermentation', () => {
    expect(ingredient('cultures').alwaysContains).toEqual(['cultured']);
    expect(ingredient('cultured_dairy').alwaysContains).toEqual(['dairy', 'cultured']);
    expect(ingredient('cheese').alwaysContains).toEqual(['dairy', 'cultured']);
    expect(ingredient('vinegar').alwaysContains).toEqual(['fermented']);
    expect(ingredient('sourdough').alwaysContains).toEqual(['fermented', 'yeast']);
  });

  it('dairy product solids are dairy, from milk or from whey', () => {
    // ADPI's standard: the name suits what's filtered from either.
    const { alwaysContains, mayComeFrom } = ingredient('dairy_product_solids');
    expect(alwaysContains).toEqual(['dairy']);
    expect(mayComeFrom).toEqual([...ingredient('whey').mayComeFrom!, 'dairy']);
  });

  it('cheese molds are fungi, and leeks and chives are alliums', () => {
    expect(ingredient('molds').alwaysContains).toEqual(['fungi']);
    expect(ingredient('onion_garlic').aliases).toEqual(expect.arrayContaining(['leek', 'chive']));
  });

  it('the many-seeded foods are the ones decided', () => {
    const manySeeded = knowledgeBase.ingredients
      .filter((i) => i.alwaysContains?.includes('many_seeded'))
      .flatMap((i) => i.aliases);
    for (const food of [
      'eggplant',
      'fig',
      'okra',
      'strawberry',
      'raspberry',
      'blackberry',
      'guava',
      'kiwi',
      'jackfruit',
      'tomato',
      'passion fruit',
      'dragon fruit',
    ]) {
      expect(manySeeded).toContain(food);
    }
    expect(ingredient('fruits').aliases).toContain('pomegranate');
    // Fruit or berries that aren't named might be many-seeded.
    expect(ingredient('fruit_unspecified').mayComeFrom).toEqual(['plant', 'many_seeded']);
  });

  it('keeps the other judgement calls', () => {
    expect(ingredient('vitamin_d2').mayComeFrom).toEqual(['yeast', 'fungi']);
    expect(ingredient('sprouts').aliases).toContain('bamboo shoots');
    expect(ingredient('amino_acids').mayComeFrom).toContain('slaughter');
    expect(ingredient('sweet_chocolate').aliases).toContain('chocolate');
  });

  // Decided 2026-10-31, in the label test set review.
  it('wheatgrass is a plain plant, while barley grass and oat grass have their own category', () => {
    expect(ingredient('wheatgrass').alwaysContains).toEqual(['plant']);
    expect(ingredient('barley_oat_grass').alwaysContains).toEqual(['cereal_grass']);
    expect(ingredient('sprouts').aliases).not.toContain('wheatgrass');
  });

  // Decided 2026-11-22, adding the words on Indian labels (build plan step 4.8e).
  it('Indian spice blends may contain onion and garlic, unlike US "spices"', () => {
    const blends = ingredient('spice_blends_india');
    expect(blends.mayComeFrom).toEqual(['plant', 'anantkay', 'anantkay_dried']);
    expect(blends.aliases).toEqual(
      expect.arrayContaining(['spices and condiments', 'garam masala', 'chaat masala']),
    );
    expect(ingredient('spices').mayComeFrom).toEqual(['plant', 'anantkay_dried']);
  });

  it('"chilli powder" is plain ground chilli, while US "chili powder" stays a blend', () => {
    expect(ingredient('peppers').aliases).toContain('chilli powder');
    expect(ingredient('chili_powder').aliases).toContain('chili powder');
    expect(ingredient('chili_powder').mayComeFrom).toContain('anantkay');
  });

  it('compounded asafoetida may hold tapioca starch, while plain asafoetida is a plant', () => {
    expect(ingredient('asafoetida_compounded').mayComeFrom).toEqual(['plant', 'anantkay']);
    expect(ingredient('spices_single').aliases).toEqual(
      expect.arrayContaining(['asafoetida', 'hing']),
    );
  });
});

describe('validateKnowledgeBase', () => {
  const base = (): KnowledgeBase => ({
    categories: [
      { id: 'plant', label: 'Plants' },
      { id: 'slaughter', label: 'Slaughter' },
      { id: 'egg', label: 'Eggs' },
    ],
    diets: [
      {
        id: 'veg',
        label: 'Vegetarian',
        presets: ['default'],
        excluded: ['slaughter'],
        settings: [
          {
            id: 'avoid_eggs',
            label: 'Avoid eggs',
            categories: ['egg'],
            defaults: { default: true },
          },
        ],
      },
    ],
    groups: [{ id: 'misc', label: 'Misc' }],
    ingredients: [
      { id: 'salt', name: 'Salt', group: 'misc', aliases: ['salt'], alwaysContains: ['plant'] },
      {
        id: 'monos',
        name: 'Mono- and diglycerides',
        group: 'misc',
        aliases: ['mono- and diglycerides', 'E471'],
        mayComeFrom: ['plant', 'slaughter'],
        concern: 'Medium',
        howToResolve: 'Manufacturer statement',
      },
    ],
    qualifiers: [{ id: 'veg', label: 'Vegetable', words: ['vegetable'], notFrom: ['slaughter'] }],
    descriptors: ['natural'],
  });

  it('accepts a valid knowledge base', () => {
    expect(validateKnowledgeBase(base())).toEqual([]);
  });

  it('catches the same spelling in two ingredients, ignoring case', () => {
    const kb = base();
    kb.ingredients[0]!.aliases.push('e471');
    expect(validateKnowledgeBase(kb)).toEqual(['alias "E471" is in both salt and monos']);
  });

  it('compares spellings the way the matcher does', () => {
    const kb = base();
    kb.ingredients[0]!.aliases.push('Mono & Diglyceride');
    expect(validateKnowledgeBase(kb)).toEqual([
      'alias "mono- and diglycerides" is in both salt and monos',
    ]);
  });

  it('keeps qualifier and descriptor words apart from spellings and each other', () => {
    const kb = base();
    kb.qualifiers[0]!.words.push('E471');
    kb.descriptors.push('vegetables', 'salt');
    expect(validateKnowledgeBase(kb)).toEqual([
      'qualifier veg: "E471" is also a spelling of monos',
      '"vegetables" is in both qualifier veg and descriptors',
      'descriptors: "salt" is also a spelling of salt',
    ]);
  });

  it('lets a qualifier word also be the spelling of an ingredient that fits it', () => {
    const kb = base();
    // "Salt" is plant-only, which the "veg" qualifier (not from slaughter) allows.
    kb.qualifiers[0]!.words.push('salt');
    expect(validateKnowledgeBase(kb)).toEqual([]);
  });

  it('checks what a qualifier refers to', () => {
    const kb = base();
    kb.qualifiers.push({ id: 'odd', label: 'Odd', words: ['odd'], appliesTo: ['sugar'] });
    kb.qualifiers[0]!.notFrom = ['meat'];
    expect(validateKnowledgeBase(kb)).toEqual([
      'qualifier veg: unknown category "meat"',
      'qualifier odd: needs onlyFrom or notFrom',
      'qualifier odd: unknown ingredient "sugar"',
    ]);
  });

  it('catches unknown categories', () => {
    const kb = base();
    kb.ingredients[0]!.alwaysContains = ['plnt'];
    expect(validateKnowledgeBase(kb)).toEqual(['ingredient salt: unknown category "plnt"']);
  });

  it('catches a setting with no default for one of the presets', () => {
    const kb = base();
    kb.diets[0]!.presets.push('strict');
    expect(validateKnowledgeBase(kb)).toEqual([
      'diet veg setting avoid_eggs: no default for preset "strict"',
    ]);
  });

  it('catches a single "may come from" category', () => {
    const kb = base();
    kb.ingredients[1]!.mayComeFrom = ['slaughter'];
    expect(validateKnowledgeBase(kb)).toEqual([
      'ingredient monos: a single "may come from" category should be "always contains"',
    ]);
  });

  it('requires a concern level and a way to resolve ambiguous ingredients', () => {
    const kb = base();
    delete kb.ingredients[1]!.concern;
    delete kb.ingredients[1]!.howToResolve;
    expect(validateKnowledgeBase(kb)).toEqual([
      'ingredient monos: ambiguous but has no concern level',
      'ingredient monos: ambiguous but has no "how to resolve"',
    ]);
  });

  it('catches duplicate ingredient ids and unknown groups', () => {
    const kb = base();
    kb.ingredients.push({ ...kb.ingredients[0]!, aliases: ['sea salt'], group: 'other' });
    expect(validateKnowledgeBase(kb)).toEqual([
      'duplicate ingredient id "salt"',
      'ingredient salt: unknown group "other"',
    ]);
  });
});
