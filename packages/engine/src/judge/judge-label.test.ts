import { describe, expect, it } from 'vitest';
import { matchLabel } from '../matcher/match-label';
import { parseLabel } from '../parser/parse-label';
import { judgeLabel, type DietChoice, type IngredientVerdict } from './judge-label';
import { expectExplained } from './testing';

const VEGETARIAN: DietChoice = { diet: 'vegetarian' };
const VEGAN: DietChoice = { diet: 'vegan' };
const JAIN_STANDARD: DietChoice = { diet: 'jain', preset: 'standard' };
const JAIN_STRICT: DietChoice = { diet: 'jain', preset: 'strict' };

// Every verdict in these tests must come with a reason.
const judge = (text: string, choice: DietChoice) =>
  expectExplained(judgeLabel(matchLabel(parseLabel(text)), choice));
const verdict = (text: string, choice: DietChoice) => judge(text, choice).verdict;
const first = (text: string, choice: DietChoice) => judge(text, choice).ingredients[0]!;

/** "text: verdict" for every ingredient that isn't a plain Yes. */
function flagged(items: IngredientVerdict[]): string[] {
  return items.filter((i) => i.verdict !== 'yes').map((i) => `${i.text}: ${i.verdict}`);
}

describe('judgeLabel: a macaroni and cheese label, with its sauce mix', () => {
  // Read from a package on 2026-11-22.
  const macaroni =
    'Enriched macaroni (wheat flour, niacin, ferrous sulfate, thiamine mononitrate, riboflavin, ' +
    'folic acid), cheese sauce mix (whey, dairy product solids, enriched wheat flour [wheat flour, ' +
    'niacin, reduced iron, thiamine mononitrate, riboflavin, folic acid], salt, food ' +
    'starch-modified, natural flavors, contains 2% or less of: annatto extract [color], soybean ' +
    'oil, dehydrated cheddar cheese [pasteurized milk, cheese culture, salt, enzymes], silicon ' +
    'dioxide, sodium phosphate). Contains milk and wheat.';

  it('is never Incomplete, and never Yes', () => {
    expect(verdict(macaroni, VEGETARIAN)).toBe('cant_confirm');
    expect(verdict(macaroni, VEGAN)).toBe('no');
    expect(verdict(macaroni, JAIN_STANDARD)).toBe('cant_confirm');
    expect(verdict(macaroni, JAIN_STRICT)).toBe('cant_confirm');
  });

  it('reads a sauce mix without its list as a sauce of no stated type', () => {
    expect(verdict('Cheese sauce mix', VEGETARIAN)).toBe('cant_confirm');
    expect(verdict('Cheese sauce mix', VEGAN)).toBe('no');
    expect(verdict('Sauce mix', JAIN_STANDARD)).toBe(verdict('Sauce', JAIN_STANDARD));
    expect(verdict('Nut mix', VEGAN)).toBe('incomplete');
  });

  it('asks where dairy product solids come from, unless rennet by-products are allowed', () => {
    expect(verdict('Dairy product solids', VEGETARIAN)).toBe('cant_confirm');
    expect(
      verdict('Dairy product solids', {
        diet: 'vegetarian',
        settings: { veg_avoid_rennet_byproducts: false },
      }),
    ).toBe('yes');
    expect(verdict('Dairy product solids', VEGAN)).toBe('no');
    expect(verdict('Dairy product solids', JAIN_STANDARD)).toBe('cant_confirm');
    expect(verdict('Dairy product solids (milk)', JAIN_STRICT)).toBe('cant_confirm');
  });
});

describe('judgeLabel: the Cheddar Crackers example from the mockup', () => {
  const crackers =
    'Enriched wheat flour (wheat flour, niacin, reduced iron, thiamine mononitrate, riboflavin, ' +
    'folic acid), vegetable oil (soybean, palm), cheese (milk, cultures, salt, enzymes), salt, ' +
    'whey, onion powder, natural flavors, paprika, yeast, annatto (color). Contains: Wheat, Milk.';

  // The mockup shows the cheese's enzymes as verified by a [Brand] rule. Brand rules come in build
  // plan step 1.5; until then they're Can't confirm, which leaves every verdict the same.
  it("is Can't confirm for vegetarians: whey, natural flavors, and the cheese's enzymes", () => {
    const result = judge(crackers, VEGETARIAN);
    expect(result.verdict).toBe('cant_confirm');
    expect(flagged(result.ingredients)).toEqual([
      'cheese: cant_confirm',
      'whey: cant_confirm',
      'natural flavors: cant_confirm',
    ]);
  });

  it('is No for Jain Standard because of the onion powder', () => {
    const result = judge(crackers, JAIN_STANDARD);
    expect(result.verdict).toBe('no');
    expect(flagged(result.ingredients)).toEqual([
      'cheese: cant_confirm',
      'whey: cant_confirm',
      'onion powder: no',
      'natural flavors: cant_confirm',
    ]);
  });

  it('is No for Jain Strict, which also avoids yeast', () => {
    const result = judge(crackers, JAIN_STRICT);
    expect(result.verdict).toBe('no');
    expect(flagged(result.ingredients)).toEqual([
      'cheese: cant_confirm',
      'whey: cant_confirm',
      'onion powder: no',
      'natural flavors: cant_confirm',
      'yeast: no',
    ]);
  });

  it('traces each verdict to its categories', () => {
    const whey = judge(crackers, VEGETARIAN).ingredients.find((i) => i.text === 'whey')!;
    expect(whey.matches).toEqual([
      {
        ingredientId: 'whey',
        verdict: 'cant_confirm',
        alwaysContains: ['dairy'],
        mayComeFrom: ['rennet_byproduct', 'fermentation_additive'],
        excludedAlways: [],
        excludedMaybe: ['rennet_byproduct'],
        ruledOut: [],
      },
    ]);
    const cheese = judge(crackers, VEGETARIAN).ingredients.find((i) => i.text === 'cheese')!;
    expect(cheese.basis).toBe('sub_ingredients');
    expect(flagged(cheese.children)).toEqual(['enzymes: cant_confirm']);
  });
});

describe('judgeLabel: one ingredient', () => {
  it('is No when it always contains an excluded category', () => {
    expect(verdict('Gelatin', VEGETARIAN)).toBe('no');
    expect(verdict('Onion Powder', JAIN_STANDARD)).toBe('no');
    expect(verdict('Onion Powder', VEGETARIAN)).toBe('yes');
  });

  it("is Can't confirm when only some of its possible sources are excluded", () => {
    expect(verdict('Mono- and Diglycerides', VEGETARIAN)).toBe('cant_confirm');
    expect(verdict('Soy Lecithin', VEGAN)).toBe('yes');
  });

  it('is No when every possible source is excluded', () => {
    // Ginger may be fresh or dried; Jain Standard avoids both.
    expect(verdict('Ginger', JAIN_STANDARD)).toBe('no');
  });

  it('is Incomplete when it, or any word in it, is unrecognized', () => {
    expect(verdict('Sriracha', VEGETARIAN)).toBe('incomplete');
    expect(verdict('Cheese Gravy', VEGETARIAN)).toBe('incomplete');
  });
});

describe('judgeLabel: the product', () => {
  it("takes the worst ingredient: No, then Incomplete, then Can't confirm, then Yes", () => {
    expect(verdict('Salt, Sugar', VEGETARIAN)).toBe('yes');
    expect(verdict('Salt, Whey', VEGETARIAN)).toBe('cant_confirm');
    expect(verdict('Whey, Sriracha', VEGETARIAN)).toBe('incomplete');
    expect(verdict('Gelatin, Sriracha', VEGETARIAN)).toBe('no');
  });

  it('is Incomplete with nothing to judge', () => {
    expect(verdict('', VEGETARIAN)).toBe('incomplete');
  });
});

describe("judgeLabel: a list whose brackets don't balance", () => {
  const UNCLOSED = {
    kind: 'unclear_structure',
    verdict: 'incomplete',
    problems: [{ kind: 'unclosed_bracket', count: 1 }],
  };

  it('is never Yes: it may be cut short or misread', () => {
    for (const choice of [VEGETARIAN, VEGAN, JAIN_STANDARD, JAIN_STRICT]) {
      const result = judge('Water, salt (', choice);
      expect(result.verdict).toBe('incomplete');
      expect(result.reasons).toEqual([UNCLOSED]);
      // Every ingredient in it still fits.
      expect(flagged(result.ingredients)).toEqual([]);
    }
    expect(judge('Salt), Sugar', VEGETARIAN).reasons).toEqual([
      {
        kind: 'unclear_structure',
        verdict: 'incomplete',
        problems: [{ kind: 'extra_bracket', bracket: ')', position: 5 }],
      },
    ]);
  });

  it('is never Yes when a bracket is closed by the wrong kind', () => {
    // "Salt (Sugar]" may be "Salt (Sugar) ... ]" with the rest of the list missing.
    for (const choice of [VEGETARIAN, VEGAN, JAIN_STANDARD, JAIN_STRICT]) {
      const result = judge('Water, Salt (Sea Salt]', choice);
      expect(result.verdict).toBe('incomplete');
      expect(result.reasons).toEqual([
        {
          kind: 'unclear_structure',
          verdict: 'incomplete',
          problems: [{ kind: 'mismatched_bracket', opened: '(', closed: ']', position: 22 }],
        },
      ]);
    }
    expect(verdict('Water, Salt (Sea Salt)', VEGETARIAN)).toBe('yes');
  });

  it("leaves a No or Can't confirm as it is", () => {
    const gelatin = judge('Salt), Gelatin', VEGETARIAN);
    expect(gelatin.verdict).toBe('no');
    expect(gelatin.reasons).toEqual([
      { kind: 'ingredients', verdict: 'no', ingredients: ['Gelatin'] },
    ]);
    expect(verdict('Salt, Whey (', VEGETARIAN)).toBe('cant_confirm');
  });

  it('adds the problem to the reasons for an Incomplete', () => {
    expect(judge('Salt, Sriracha (', VEGETARIAN).reasons).toEqual([
      { kind: 'ingredients', verdict: 'incomplete', ingredients: ['Sriracha'] },
      UNCLOSED,
    ]);
    expect(judge('(', VEGETARIAN).reasons).toEqual([
      { kind: 'nothing_to_judge', verdict: 'incomplete' },
      UNCLOSED,
    ]);
  });

  it("doesn't count a stray bracket in a warning or footnote, which hides no ingredient", () => {
    for (const choice of [VEGETARIAN, VEGAN, JAIN_STANDARD, JAIN_STRICT]) {
      expect(verdict('Water, Salt. May contain milk (', choice)).toBe('yes');
      expect(verdict('Water, Salt*. *Organic (', choice)).toBe('yes');
    }
    // A stray bracket in the ingredients still counts.
    expect(verdict('Water, Salt). May contain milk.', VEGETARIAN)).toBe('incomplete');
    expect(verdict('Water, Salt (Sea Salt. May contain milk', VEGETARIAN)).toBe('incomplete');
  });

  it('is never Yes when a bracket in a warning swallowed what may be ingredients', () => {
    const result = judge('Water, Salt. May contain milk (and eggs. Gelatin, Sugar).', VEGETARIAN);
    expect(result.verdict).toBe('incomplete');
    expect(result.reasons).toEqual([
      {
        kind: 'unclear_structure',
        verdict: 'incomplete',
        problems: [{ kind: 'statement_runs_on', position: 42 }],
      },
    ]);
    expect(verdict('Water, Salt. May contain milk.) Gelatin, Sugar.', VEGETARIAN)).toBe(
      'incomplete',
    );
  });

  it("doesn't trust an allergen statement whose brackets don't match up", () => {
    // With no egg in a statement it can read, lecithin is soy. "Soy (" may be cut short.
    expect(verdict('Lecithin, Sugar. Contains: Soy.', VEGETARIAN)).toBe('yes');
    for (const text of [
      'Lecithin, Sugar. Contains: Soy (',
      'Lecithin, Sugar. Contains: Soy), Milk.',
    ]) {
      const result = judge(text, VEGETARIAN);
      expect(result.verdict, text).toBe('cant_confirm');
      expect(result.ruledOutByAllergenStatement, text).toEqual([]);
    }
    // The ingredients themselves are fine.
    expect(verdict('Water, Salt. Contains: Milk (', VEGETARIAN)).toBe('yes');
  });

  it('still says Yes for an "or" list read as all present, which can only be stricter', () => {
    expect(verdict('Flour, Canola Oil, or Soybean Oil', VEGETARIAN)).toBe('yes');
  });
});

describe('judgeLabel: presets, settings and overrides', () => {
  it('uses the preset defaults', () => {
    expect(verdict('Yeast', JAIN_STANDARD)).toBe('yes');
    expect(verdict('Yeast', JAIN_STRICT)).toBe('no');
    expect(verdict('Distilled Vinegar', JAIN_STRICT)).toBe('no');
    expect(verdict('Okra', JAIN_STANDARD)).toBe('yes');
    expect(verdict('Okra', JAIN_STRICT)).toBe('no');
    expect(verdict('Cheese Cultures', JAIN_STRICT)).toBe('yes');
    expect(judge('Salt', { diet: 'jain' }).preset).toBe('standard');
  });

  it('applies settings the shopper changed', () => {
    expect(verdict('Eggs', VEGETARIAN)).toBe('no');
    expect(verdict('Eggs', { diet: 'vegetarian', settings: { veg_avoid_eggs: false } })).toBe(
      'yes',
    );
    const cultured = { ...JAIN_STRICT, settings: { jain_avoid_cultured: true } };
    expect(verdict('Cheese Cultures', cultured)).toBe('no');
  });

  it('allows wheatgrass for Jain, and barley and oat grass for Jain Standard only', () => {
    for (const preset of [JAIN_STANDARD, JAIN_STRICT])
      expect(verdict('Wheatgrass', preset)).toBe('yes');
    for (const grass of ['Barley Grass', 'Oat Grass']) {
      expect(verdict(grass, JAIN_STANDARD)).toBe('yes');
      expect(verdict(grass, JAIN_STRICT)).toBe('no');
      const allowed = { ...JAIN_STRICT, settings: { jain_avoid_cereal_grasses: false } };
      expect(verdict(grass, allowed)).toBe('yes');
    }
  });

  it('avoids honey for Jain by default, with a setting to allow it', () => {
    for (const preset of [JAIN_STANDARD, JAIN_STRICT]) {
      expect(verdict('Honey', preset)).toBe('no');
      expect(verdict('Honey', { ...preset, settings: { jain_avoid_honey: false } })).toBe('yes');
    }
    expect(first('Honey', JAIN_STANDARD).reasons).toMatchObject([
      {
        kind: 'contains',
        categories: [{ id: 'bee', excludedBy: { by: 'setting', setting: 'jain_avoid_honey' } }],
      },
    ]);
    // Vegan always avoids it.
    expect(verdict('Honey', VEGAN)).toBe('no');
  });

  it('applies category overrides, and says so', () => {
    const allowEggs = { diet: 'jain', categories: { egg: 'allow' as const } };
    expect(verdict('Eggs', allowEggs)).toBe('yes');
    expect(judge('Eggs', allowEggs).allowedByOverride).toEqual(['egg']);
    const noDairy = { diet: 'vegetarian', categories: { dairy: 'avoid' as const } };
    expect(verdict('Milk', noDairy)).toBe('no');
    expect(judge('Milk', noDairy).excluded).toContainEqual({ category: 'dairy', by: 'override' });
  });

  it('applies ingredient overrides, and says so', () => {
    const onion = first('Onion Powder', {
      ...JAIN_STANDARD,
      ingredients: { onion_garlic: 'allow' },
    });
    expect(onion.verdict).toBe('yes');
    expect(onion.matches[0]!.override).toBe('allow');
    expect(
      verdict('Natural Flavors', { diet: 'vegan', ingredients: { natural_flavors: 'avoid' } }),
    ).toBe('no');
  });

  it('records why each category is excluded', () => {
    const { excluded } = judge('Salt', JAIN_STANDARD);
    expect(excluded).toContainEqual({ category: 'anantkay', by: 'diet' });
    expect(excluded).toContainEqual({
      category: 'anantkay_dried',
      by: 'setting',
      setting: 'jain_avoid_dried_roots',
    });
  });

  it("rejects a diet, preset, setting, category or ingredient it doesn't know", () => {
    expect(() => verdict('Salt', { diet: 'paleo' })).toThrow('Unknown diet "paleo"');
    expect(() => verdict('Salt', { diet: 'jain', preset: 'loose' })).toThrow('Unknown preset');
    expect(() => verdict('Salt', { diet: 'vegan', settings: { avoid_salt: true } })).toThrow(
      'Unknown setting',
    );
    expect(() => verdict('Salt', { diet: 'vegan', categories: { meat: 'avoid' } })).toThrow(
      'Unknown category',
    );
    expect(() => verdict('Salt', { diet: 'vegan', ingredients: { salty: 'avoid' } })).toThrow(
      'Unknown ingredient',
    );
  });
});

describe('judgeLabel: sub-ingredients', () => {
  it("let a composite food's full list settle what it may contain", () => {
    const cheese = first('Cheese (Milk, Cultures, Salt, Microbial Enzymes)', VEGETARIAN);
    expect(cheese).toMatchObject({ verdict: 'yes', basis: 'sub_ingredients' });
    expect(verdict('Cheese (Milk, Salt, Enzymes)', VEGETARIAN)).toBe('cant_confirm');
    expect(verdict('Seasoning (Salt, Paprika, Onion Powder)', VEGETARIAN)).toBe('yes');
    expect(verdict('Seasoning (Salt, Paprika, Onion Powder)', JAIN_STANDARD)).toBe('no');
  });

  it('still count what the food always contains', () => {
    // Butter is always butter, which Jain Strict avoids, whatever it's made from.
    expect(verdict('Butter (Cream, Salt)', JAIN_STRICT)).toBe('no');
  });

  it("don't settle anything when they only name allergens", () => {
    // "(milk)" is an allergen note: the seasoning could still contain meat.
    expect(verdict('Seasoning (Milk)', VEGETARIAN)).toBe('cant_confirm');
    expect(verdict('Natural Flavor (Contains Milk)', VEGAN)).toBe('no');
    expect(verdict('Whey (Milk)', VEGETARIAN)).toBe('cant_confirm');
  });

  it("don't settle anything when the list is partial", () => {
    expect(verdict('Spices (Including Paprika)', JAIN_STANDARD)).toBe('cant_confirm');
  });

  it("don't settle a single substance, but still count", () => {
    const flavor = first('Natural Flavor (Smoke Flavor)', VEGETARIAN);
    expect(flavor).toMatchObject({ verdict: 'cant_confirm', basis: 'both' });
  });

  it('say what an unrecognized ingredient is', () => {
    const leavening = first('Leavening (Baking Soda, Monocalcium Phosphate)', VEGAN);
    expect(leavening).toMatchObject({ verdict: 'yes', basis: 'sub_ingredients' });
    expect(verdict('Filling (Milk)', VEGETARIAN)).toBe('incomplete');
    expect(verdict('Filling (Salt, Sriracha)', VEGETARIAN)).toBe('incomplete');
  });

  it("don't settle a partly recognized name they aren't the recipe of", () => {
    // Nothing ties "(salt)" to "mystery", and the whey is still whey.
    const whey = first('Whey Mystery (Salt)', VEGETARIAN);
    expect(whey).toMatchObject({ verdict: 'incomplete', basis: 'unrecognized' });
    expect(whey.reasons).toEqual([
      { kind: 'unrecognized', verdict: 'incomplete', words: ['Mystery'] },
    ]);
    expect(whey.matches).toMatchObject([{ ingredientId: 'whey', verdict: 'cant_confirm' }]);
    expect(verdict('Whey Mystery (Salt)', VEGAN)).toBe('no');
    // The list doesn't name the honey, so it isn't the honey crisp's recipe.
    expect(verdict('Honey Crisp (Rice Flour, Sugar)', VEGETARIAN)).toBe('incomplete');
    expect(verdict('Honey Crisp (Rice Flour, Sugar)', VEGAN)).toBe('no');
  });

  it('only count what the list definitely contains, not its options', () => {
    // The salt is only one of the options, so nothing ties the list to "mystery".
    for (const text of [
      'Salt Mystery (Salt or Water)',
      'Salt Mystery (Salt and/or Water)',
      'Salt Mystery (Contains One or More of the Following: Salt, Water)',
      'Salt Mystery (Water, Salt or Sugar)',
      'Rice Crisp (Sugar, Flour (Rice Flour or Wheat Flour))',
    ]) {
      const item = first(text, VEGETARIAN);
      expect(item.verdict, text).toBe('incomplete');
      expect(item.basis, text).toBe('unrecognized');
    }
    // An option under something the list does contain is still an option.
    expect(verdict('Rice Crisp (Rice Flour, Oil (Canola or Sunflower))', VEGETARIAN)).toBe('yes');
  });

  it('let no partly recognized child slip through as Yes to its parent', () => {
    // The child is Incomplete, so neither the seasoning nor the filling can be settled by it.
    expect(verdict('Seasoning (Salt Mystery (Salt or Water))', VEGETARIAN)).toBe('incomplete');
    expect(verdict('Filling: Salt Mystery (Salt or Water), Sugar', VEGETARIAN)).toBe('incomplete');
    expect(verdict('Salt Mystery (Salt Gizmo (Salt or Water))', VEGETARIAN)).toBe('incomplete');
  });

  it('settle a partly recognized name they are plainly the recipe of', () => {
    // Everything recognized in the name is in the list, so "crisp" names the food's form.
    const rice = first('Rice Crisp (Rice Flour, Sugar, Salt)', VEGETARIAN);
    expect(rice).toMatchObject({ verdict: 'yes', basis: 'sub_ingredients' });
    const soy = 'Soy Protein Crisp (Soy Protein Isolate, Tapioca Starch, Salt)';
    expect(verdict(soy, VEGAN)).toBe('yes');
    // A composite food's list settles the words that describe it.
    const chocolate =
      'Dark Chocolate Compound (Sugar, Palm Kernel Oil, Cocoa, Sunflower Lecithin, Salt)';
    expect(first(chocolate, VEGETARIAN)).toMatchObject({
      verdict: 'yes',
      basis: 'sub_ingredients',
    });
    // A section header's items are its contents.
    expect(verdict('Vanilla Sandwich Cookie: Wheat Flour, Sugar, Salt', VEGETARIAN)).toBe('yes');
  });

  it('still judge the other entries in a partly recognized name they settle', () => {
    const seasoning = first('Whey Mystery Seasoning (Salt, Paprika)', VEGETARIAN);
    expect(seasoning).toMatchObject({ verdict: 'cant_confirm', basis: 'sub_ingredients' });
    expect(seasoning.reasons).toMatchObject([
      { kind: 'may_come_from', ingredient: { id: 'whey' } },
    ]);
    expect(verdict('Whey Crisp (Whey, Salt)', VEGETARIAN)).toBe('cant_confirm');
  });
});

describe("judgeLabel: reasons, in the ingredient database's words", () => {
  const crackers =
    'cheese (milk, cultures, salt, enzymes), salt, whey, onion powder, natural flavors. ' +
    'Contains: Milk.';

  it("explains a Can't confirm with the excluded source, why it's excluded, and the hints", () => {
    const whey = judge(crackers, VEGETARIAN).ingredients.find((i) => i.text === 'whey')!;
    expect(whey.reasons).toEqual([
      {
        kind: 'may_come_from',
        verdict: 'cant_confirm',
        ingredient: {
          id: 'whey',
          name: 'Whey',
          typicalSourceUs:
            'Depends on the cheese it came from; acid whey (e.g. from Greek yogurt) involves no rennet',
          concern: 'Medium',
          howToResolve: 'Manufacturer statement about the rennet; vegetarian certification',
        },
        categories: [
          {
            id: 'rennet_byproduct',
            label: 'Whey/lactose from animal-rennet cheese',
            excludedBy: {
              by: 'setting',
              setting: 'veg_avoid_rennet_byproducts',
              label: 'Avoid whey/lactose from animal-rennet cheese',
            },
          },
        ],
        fittingSources: [
          { id: 'fermentation_additive', label: 'Purified additives made by fermentation' },
        ],
      },
    ]);
  });

  it('explains a No with the category the diet always excludes', () => {
    const onion = judge(crackers, JAIN_STANDARD).ingredients.find(
      (i) => i.text === 'onion powder',
    )!;
    expect(onion.reasons).toMatchObject([
      {
        kind: 'contains',
        verdict: 'no',
        ingredient: { id: 'onion_garlic', name: 'Onion & garlic (all forms)' },
        categories: [
          { id: 'anantkay', label: 'Roots, bulbs, tubers & sprouts', excludedBy: { by: 'diet' } },
        ],
      },
    ]);
  });

  it('explains a Yes with what the ingredient is', () => {
    expect(first('Salt', VEGAN).reasons).toMatchObject([
      {
        kind: 'fits',
        verdict: 'yes',
        categories: [{ id: 'synthetic', label: 'Synthetic or mineral' }],
      },
    ]);
  });

  it('points to the sub-ingredients or options that decided it', () => {
    const cheese = judge(crackers, VEGETARIAN).ingredients[0]!;
    expect(cheese.reasons).toEqual([
      { kind: 'ingredients', verdict: 'cant_confirm', ingredients: ['enzymes'] },
    ]);
    expect(first('Lard and/or Soybean Oil', VEGETARIAN).reasons).toEqual([
      { kind: 'options', verdict: 'cant_confirm', ingredients: ['Lard', 'Soybean Oil'] },
    ]);
  });

  it("lists the words it didn't recognize", () => {
    expect(first('Sriracha', VEGETARIAN).reasons).toEqual([
      { kind: 'unrecognized', verdict: 'incomplete', words: ['Sriracha'] },
    ]);
    expect(first('Cheese Gravy', VEGETARIAN).reasons).toEqual([
      { kind: 'unrecognized', verdict: 'incomplete', words: ['Gravy'] },
    ]);
  });

  it('says when an override or the allergen statement decided it', () => {
    const onion = first('Onion Powder', {
      ...JAIN_STANDARD,
      ingredients: { onion_garlic: 'allow' },
    });
    expect(onion.reasons).toMatchObject([{ kind: 'override', verdict: 'yes', override: 'allow' }]);
    const eggs = first('Eggs', { diet: 'jain', categories: { egg: 'allow' } });
    expect(eggs.reasons).toMatchObject([
      { kind: 'fits', categories: [{ id: 'egg', allowedByOverride: true }] },
    ]);
    const lecithin = first('Lecithin, Sugar. Contains: Soy.', VEGETARIAN);
    expect(lecithin.reasons).toMatchObject([
      { kind: 'fits', categories: [{ id: 'plant' }], ruledOut: [{ id: 'egg', label: 'Eggs' }] },
    ]);
  });

  it('names the ingredients that decided the product', () => {
    expect(judge(crackers, VEGETARIAN).reasons).toEqual([
      {
        kind: 'ingredients',
        verdict: 'cant_confirm',
        ingredients: ['cheese', 'whey', 'natural flavors'],
      },
    ]);
    expect(judge('', VEGETARIAN).reasons).toEqual([
      { kind: 'nothing_to_judge', verdict: 'incomplete' },
    ]);
  });
});

describe('judgeLabel: section headers', () => {
  it('judges a header that names no ingredient by the items under it', () => {
    expect(verdict('Crust: Wheat Flour, Water. Filling: Sugar Snap Peas', VEGAN)).toBe('yes');
    const result = judge('Crust: Wheat Flour. Filling: Gelatin, Sugar', VEGETARIAN);
    expect(result.ingredients.map((i) => [i.text, i.verdict])).toEqual([
      ['Crust', 'yes'],
      ['Filling', 'no'],
    ]);
  });

  it('keeps an ingredient that a missing comma ran into a header', () => {
    expect(verdict('Skim Milk, Salt, Kosher Rennet Crust: Water, Corn Meal', VEGETARIAN)).toBe(
      'cant_confirm',
    );
    expect(verdict('Bacon Cured With: Water, Brown Sugar, Sodium Nitrite', VEGETARIAN)).toBe('no');
  });

  it('lets the items under a header settle the food it names', () => {
    // Pasta can have egg, but these noodles list what they're made of.
    expect(verdict('Noodle: Wheat Flour, Palm Oil, Salt. Soup Base: Salt, Sugar', VEGETARIAN)).toBe(
      'yes',
    );
    expect(verdict('Noodle', VEGETARIAN)).toBe('cant_confirm');
    // What the named food always contains still counts.
    expect(verdict('Tuna Ingredients: Water, Salt', VEGETARIAN)).toBe('no');
  });

  it("doesn't let a header's unrecognized words disappear", () => {
    // Nothing says "salt mystery" is a part of the product, and its list doesn't have the salt.
    const header = first('Salt Mystery: Water', VEGETARIAN);
    expect(header).toMatchObject({ verdict: 'incomplete', basis: 'unrecognized' });
    expect(header.reasons).toEqual([
      { kind: 'unrecognized', verdict: 'incomplete', words: ['Mystery'] },
    ]);
    expect(verdict('Water, Salt Mystery: Water, Sugar', VEGAN)).toBe('incomplete');
  });

  it('lets a header that names a part of the product, or lists its recognized words, hold its recipe', () => {
    // "Cookie" names a part of the product, so the list is the cookie's recipe. The vanilla is
    // still judged on its own.
    const cookie = first('Vanilla Sandwich Cookie: Wheat Flour, Sugar, Salt', VEGETARIAN);
    expect(cookie).toMatchObject({ verdict: 'yes', basis: 'sub_ingredients' });
    expect(verdict('Vanilla Sandwich Cookie: Wheat Flour, Sugar, Salt', VEGAN)).toBe(
      'cant_confirm',
    );
    expect(verdict('Salt Mystery Filling: Water', VEGETARIAN)).toBe('yes');
    expect(verdict('Honey Zorble Cookies: Wheat Flour', VEGETARIAN)).toBe('yes');
    expect(verdict('Honey Zorble Cookies: Wheat Flour', VEGAN)).toBe('no');
    // Only the last word counts: "Filling Mystery" is a kind of mystery, not a filling.
    expect(verdict('Salt Filling Mystery: Water', VEGETARIAN)).toBe('incomplete');
    // Everything recognized in the header is in its list.
    expect(verdict('Salt Mystery: Salt, Water', VEGETARIAN)).toBe('yes');
    expect(verdict('Salt Mystery: Salt or Water', VEGETARIAN)).toBe('incomplete');
    // A header with nothing recognized is settled by its list, like "leavening (baking soda)".
    expect(verdict('Mystery: Water, Salt', VEGETARIAN)).toBe('yes');
  });
});

describe('judgeLabel: label test set findings', () => {
  it("doesn't read sunflower butter as dairy butter", () => {
    expect(verdict('Sunflower Butter (Sunflower Seeds)', VEGAN)).toBe('yes');
  });

  it('keeps a misprinted "May contains" warning out of the verdict', () => {
    expect(verdict('Wheat Flour, Salt. May contains traces of egg.', VEGETARIAN)).toBe('yes');
  });
});

describe('judgeLabel: foods that need their sub-ingredients', () => {
  it("can't confirm a sauce, base, bread or filled pasta on its own", () => {
    for (const text of [
      'Hot Pepper Sauce',
      'Vegetable Base',
      'Bread Crumbs',
      'Cheese Tortellini',
    ]) {
      expect(verdict(text, VEGETARIAN), text).toBe('cant_confirm');
    }
    expect(verdict('Refried Beans', VEGETARIAN)).toBe('cant_confirm');
  });

  it('settles them from the sub-ingredients', () => {
    expect(verdict('Bread Crumbs (Wheat Flour, Salt, Yeast)', VEGETARIAN)).toBe('yes');
    expect(verdict('Vegetarian Refried Beans (Cooked Beans, Water, Salt)', VEGETARIAN)).toBe('yes');
    expect(verdict('Chicken Base (Chicken Meat, Salt)', VEGETARIAN)).toBe('no');
  });

  it('still judges whatever else the name says on its own', () => {
    const sauce =
      'Cayenne Pepper Sauce (Aged Cayenne Red Peppers, Distilled Vinegar, Salt, Garlic)';
    expect(verdict(sauce, VEGETARIAN)).toBe('yes');
    expect(verdict(sauce, JAIN_STANDARD)).toBe('no');
    expect(verdict('Honey Coating (Sugar, Wheat Starch, Honey)', VEGETARIAN)).toBe('yes');
    expect(verdict('Honey Coating (Sugar, Wheat Starch)', VEGAN)).toBe('no');
    // A missing comma ran sugar into the soy sauce; the soy sauce's list says nothing about it.
    const sugar = first('Soy Sauce Sugar (Water, Wheat, Soybeans, Salt)', VEGAN);
    expect(sugar.verdict).toBe('cant_confirm');
    expect(sugar.reasons.map((r) => r.kind)).toEqual(['may_come_from']);
  });

  it('knows pico de gallo always has tomato and onion', () => {
    expect(verdict('Pico de Gallo', VEGAN)).toBe('yes');
    expect(verdict('Pico de Gallo', JAIN_STANDARD)).toBe('no');
  });
});

describe('judgeLabel: options', () => {
  it('reads "and/or" as one of the options', () => {
    const fat = first('Lard and/or Soybean Oil', VEGETARIAN);
    expect(fat).toMatchObject({ verdict: 'cant_confirm', basis: 'options' });
    expect(verdict('Lard or Tallow', VEGETARIAN)).toBe('no');
    expect(verdict('Shortening (Lard and/or Hydrogenated Soybean Oil)', VEGETARIAN)).toBe(
      'cant_confirm',
    );
  });

  it('is Yes when every option fits', () => {
    const oil = 'Vegetable Oil (Contains One or More of the Following: Canola Oil, Soybean Oil)';
    expect(verdict(oil, VEGAN)).toBe('yes');
  });
});

describe('judgeLabel: the US allergen statement', () => {
  it("rules out milk and egg it doesn't list, but never meat", () => {
    const result = judge('Natural Flavors, Salt. Contains: Wheat.', VEGAN);
    expect(result.ruledOutByAllergenStatement).toEqual([
      'dairy',
      'butter',
      'rennet_byproduct',
      'egg',
    ]);
    expect(result.ingredients[0]!.matches[0]!.ruledOut).toEqual(['dairy', 'egg']);
    expect(result.verdict).toBe('cant_confirm');
  });

  it('can settle an ingredient on its own', () => {
    // Lecithin is soy or egg; with no egg in the allergen statement, it's soy.
    expect(verdict('Lecithin, Sugar. Contains: Soy.', VEGETARIAN)).toBe('yes');
    expect(verdict('Lecithin, Sugar', VEGETARIAN)).toBe('cant_confirm');
    expect(verdict('Lecithin. Contains: Milk, Soy.', VEGETARIAN)).toBe('yes');
  });

  it('counts only a statement it can fully read', () => {
    expect(verdict('Lecithin. Contains: Mollusks.', VEGETARIAN)).toBe('cant_confirm');
  });
});

describe('judgeLabel: "may contain" warnings', () => {
  it("never count: they're about cross-contact, not the recipe", () => {
    const oats = 'Oats. May contain milk and eggs. Made on shared equipment with fish.';
    expect(verdict(oats, VEGAN)).toBe('yes');
    expect(verdict(oats, VEGETARIAN)).toBe('yes');
  });
});

// Build plan step 4.8e: Indian packs, as sold at Indian grocers in the US.
describe('judgeLabel: typical Indian snacks', () => {
  const all = (text: string) => ({
    vegetarian: verdict(text, VEGETARIAN),
    vegan: verdict(text, VEGAN),
    jainStandard: verdict(text, JAIN_STANDARD),
    jainStrict: verdict(text, JAIN_STRICT),
  });
  /** Ingredients that aren't recognized, for any diet. */
  const incomplete = (text: string) =>
    [VEGETARIAN, VEGAN, JAIN_STANDARD, JAIN_STRICT].flatMap((choice) =>
      judge(text, choice)
        .ingredients.filter((i) => i.verdict === 'incomplete')
        .map((i) => i.text),
    );

  // The puffed rice mix from the USDA sample whose "palmolein" made it Incomplete for every diet but
  // Jain. "VEG." ends a sentence for the parser, so "VEG" is read on its own, as vegetables.
  const bhelMix =
    'PUFFED RICE, CHICK PEA FLOUR, WHEAT FLOUR, CHICK PEAS, VEG. REFINED PALMOLEIN OIL, SUGAR, ' +
    'IODIZED SALT, TURMERIC, ROCK SALT, CHILLI POWDER, CUMMIN SEED, DRY MANGO POWDER, ' +
    'BLACK PEPPER, ASAFOETIDA & CONDIMENTS';

  it('recognizes every ingredient of the puffed rice mix', () => {
    expect(incomplete(bhelMix)).toEqual([]);
    expect(all(bhelMix)).toEqual({
      vegetarian: 'yes',
      vegan: 'cant_confirm',
      jainStandard: 'no',
      jainStrict: 'no',
    });
    expect(flagged(judge(bhelMix, JAIN_STANDARD).ingredients)).toEqual([
      'SUGAR: cant_confirm',
      'TURMERIC: no',
      'ASAFOETIDA & CONDIMENTS: cant_confirm',
    ]);
  });

  it('recognizes a gram flour and rice flakes mix, and it fits every diet', () => {
    const mix =
      'Bengal gram flour (34%), Rice flakes (17%), Edible Vegetable Oil (Palmolein), Peanuts, ' +
      'Rice flour, Fried gram dal, Iodised Salt, Red chilli powder, Cumin, Black pepper, Ajowan, ' +
      'Curry leaves and Asafoetida. Allergen Note: Contains Peanut.';
    expect(incomplete(mix)).toEqual([]);
    expect(all(mix)).toEqual({
      vegetarian: 'yes',
      vegan: 'yes',
      jainStandard: 'yes',
      jainStrict: 'yes',
    });
  });

  // Decided 2026-11-22.
  it('reads "spices & condiments" as possibly onion and garlic, until the label lists them', () => {
    const snack =
      'Gram Pulse Flour, Edible Vegetable Oil (Palmolein Oil), Moth Dal Flour, ' +
      'Spices & Condiments, Iodised Salt, Acidity Regulator (INS 330), Antioxidant (INS 319)';
    expect(all(snack)).toEqual({
      vegetarian: 'yes',
      vegan: 'yes',
      jainStandard: 'cant_confirm',
      jainStrict: 'cant_confirm',
    });
    // Unlike US "spices", it stays a question for a shopper who allows dried roots.
    const allowRoots: DietChoice = {
      ...JAIN_STANDARD,
      settings: { jain_avoid_dried_roots: false },
    };
    expect(verdict('Gram Flour, Spices & Condiments', allowRoots)).toBe('cant_confirm');
    expect(verdict('Gram Flour, Spices', allowRoots)).toBe('yes');
    // The list settles it.
    expect(verdict('Gram Flour, Spices & Condiments (Onion Powder, Cumin)', JAIN_STANDARD)).toBe(
      'no',
    );
    expect(verdict('Gram Flour, Garam Masala (Cumin, Clove, Cardamom)', JAIN_STANDARD)).toBe('yes');
  });

  it('reads "chilli powder" as plain chilli and US "chili powder" as a blend', () => {
    expect(verdict('Peanuts, Red Chilli Powder, Salt', JAIN_STANDARD)).toBe('yes');
    expect(verdict('Peanuts, Chili Powder, Salt', JAIN_STANDARD)).toBe('cant_confirm');
  });

  it('reads compounded asafoetida as possibly tapioca starch, until the label names the flour', () => {
    expect(verdict('Peanuts, Compounded Asafoetida', JAIN_STANDARD)).toBe('cant_confirm');
    expect(
      verdict(
        'Peanuts, Compounded Asafoetida (Wheat Flour, Gum Arabic, Asafoetida)',
        JAIN_STANDARD,
      ),
    ).toBe('yes');
    expect(verdict('Peanuts, Asafoetida', JAIN_STANDARD)).toBe('yes');
  });

  it('keeps Class II preservatives a question for vegans: nisin can carry milk solids', () => {
    expect(verdict('Mango, Sugar, Class II Preservatives', VEGETARIAN)).toBe('yes');
    expect(flagged(judge('Mango, Class II Preservatives', VEGAN).ingredients)).toEqual([
      'Class II Preservatives: cant_confirm',
    ]);
    expect(verdict('Mango, Class II Preservatives (INS 211)', VEGAN)).toBe('yes');
  });

  it('no longer reads curry leaves as curry powder, or vegetable ghee as dairy', () => {
    expect(verdict('Rice Flour, Curry Leaves, Salt', JAIN_STANDARD)).toBe('yes');
    expect(verdict('Wheat Flour, Vegetable Ghee, Salt', VEGAN)).toBe('yes');
    expect(verdict('Wheat Flour, Desi Ghee, Salt', VEGAN)).toBe('no');
  });
});

describe('judgeLabel: where it comes from, and trade shorthand', () => {
  it('fits every diet for roasted, salted cashews that say where they were grown', () => {
    // A real USDA label, which was Incomplete for every diet over "R/S" and the countries.
    const label =
      'CASHEWS R/S (CASHEWS[PRODUCT OF BRAZIL, INDIA, TANZANIA, VIETNAM], PEANUT AND/OR COTTONSEED OIL, SALT) MANUFACTURED IN A PLANT THAT USES MILK, PEANUTS, TREENUTS, EGGS, SOY, WHEAT AND SULFUR DIOXIDE.';
    for (const choice of [VEGETARIAN, VEGAN, JAIN_STANDARD, JAIN_STRICT]) {
      expect(verdict(label, choice)).toBe('yes');
    }
  });

  it('reads "Product of Turkey" as a place, not as meat', () => {
    // A real label: "Turkey" used to make dried apricots No for every diet.
    const label =
      'DRIED APRICOTS (PRODUCT OF TURKEY), SULFITES [SULFUR DIOXIDE AND/OR SODIUM METABISULFITE AS PRESERVATIVES].';
    for (const choice of [VEGETARIAN, VEGAN, JAIN_STANDARD, JAIN_STRICT]) {
      expect(verdict(label, choice)).toBe('yes');
    }
  });

  it('still judges an ingredient that runs into or follows a country note', () => {
    // Each is a label a note could have hidden something in: the verdict mustn't become a Yes.
    for (const [label, expected] of [
      // A country that's also a food, after the first.
      ['Cocoa, Sugar. Product of USA, Turkey.', 'no'],
      // A missing country before one that's also a food.
      ['Salt, Country of origin: / Turkey, Salt', 'no'],
      ['Salt (Product of / Turkey)', 'no'],
      // A new sentence, a removed statement or a semicolon ends the list of countries.
      ['Salt, Product of Canada. Contains: Soy. Malta.', 'incomplete'],
      ['Salt, Product of Canada; Malta.', 'incomplete'],
      ['Salt. Country of origin: India; Pork.', 'no'],
      // A country that's also something else, or a header, isn't taken.
      ['Salt, Sauce (salt, Product of India, Malta)', 'incomplete'],
      ['Salt, Product of Canada, t.o.g.o.', 'incomplete'],
      ['Salt, Product of Canada, I.ndia', 'incomplete'],
      ['Salt, Product of Turkey:, Salt', 'no'],
      ['Salt (Product of Turkey:)', 'no'],
      // "Packed in" can say what a food is packed in, and "the turkey" is never the country.
      ['Rice (Packed in turkey), Salt', 'no'],
      ['Rice (Packed in the turkey), Salt', 'no'],
      ['Rice (Made in the turkey), Salt', 'no'],
      // Only "product of", "country of origin", "imported from" and "grown in" can't mean a food.
      ['Rice Stuffing (Rice, Salt, Made in turkey)', 'no'],
      ['Seasoning (Salt, Origin: Turkey)', 'no'],
      // A note on the ingredient before can't reach back past an origin note.
      ['Salt. Product of Canada. Added to preserve freshness with pork gelatin.', 'incomplete'],
      // A note ends a section, so what follows isn't one of its options.
      ['Salt, Filling: salt, or sugar, Country of origin: India, Pork', 'no'],
      ['Salt, Filling: salt, or sugar, Product of Canada, ToGo:, Pork', 'no'],
      // Look-alikes of a note.
      ['Salt. Packed in natural pork casing.', 'no'],
      ['Sugar, Gelatin (product of animal origin).', 'no'],
    ] as const) {
      expect(verdict(label, VEGETARIAN), label).toBe(expected);
    }
  });
});
