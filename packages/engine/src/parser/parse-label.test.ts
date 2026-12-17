import { describe, expect, it } from 'vitest';
import { parseLabel, type ParsedIngredient } from './parse-label';

/** A compact view of the tree: "name", or "name(child, child)", with "|" between options. */
function outline(items: ParsedIngredient[]): string[] {
  return items.map((i) => {
    if (i.children.length === 0) return i.text;
    return `${i.text}(${outline(i.children).join(i.childrenAreAlternatives ? ' | ' : ', ')})`;
  });
}

describe('parseLabel: lists and nesting', () => {
  it('reads a simple list with an "Ingredients:" header and a final period', () => {
    const label = parseLabel('Ingredients: Water, Sugar, Salt.');
    expect(outline(label.ingredients)).toEqual(['Water', 'Sugar', 'Salt']);
    expect(label.warnings).toEqual([]);
  });

  it('reads an all-caps label with an allergen statement', () => {
    const label = parseLabel('INGREDIENTS: WHOLE GRAIN OATS, SUGAR, SALT. CONTAINS: WHEAT.');
    expect(outline(label.ingredients)).toEqual(['WHOLE GRAIN OATS', 'SUGAR', 'SALT']);
    expect(label.contains).toEqual(['WHEAT']);
  });

  it('reads the Cheddar Crackers example from the mockup', () => {
    const label = parseLabel(
      'Enriched wheat flour (wheat flour, niacin, reduced iron, thiamine mononitrate, riboflavin, folic acid), ' +
        'vegetable oil (soybean, palm), cheese (milk, cultures, salt, enzymes), salt, whey, onion powder, ' +
        'natural flavors, paprika, yeast, annatto (color). Contains: Wheat, Milk.',
    );
    expect(outline(label.ingredients)).toEqual([
      'Enriched wheat flour(wheat flour, niacin, reduced iron, thiamine mononitrate, riboflavin, folic acid)',
      'vegetable oil(soybean, palm)',
      'cheese(milk, cultures, salt, enzymes)',
      'salt',
      'whey',
      'onion powder',
      'natural flavors',
      'paprika',
      'yeast',
      'annatto',
    ]);
    expect(label.ingredients.at(-1)?.purpose).toBe('color');
    expect(label.contains).toEqual(['Wheat', 'Milk']);
  });

  it('reads brackets with parentheses nested inside', () => {
    const label = parseLabel(
      'Enriched Flour [Wheat Flour, Niacin, Reduced Iron, Thiamine Mononitrate (Vitamin B1), ' +
        'Riboflavin (Vitamin B2), Folic Acid], Sugar',
    );
    expect(outline(label.ingredients)).toEqual([
      'Enriched Flour(Wheat Flour, Niacin, Reduced Iron, Thiamine Mononitrate(Vitamin B1), Riboflavin(Vitamin B2), Folic Acid)',
      'Sugar',
    ]);
  });

  it('keeps sub-ingredients three levels deep', () => {
    const label = parseLabel(
      'Seasoning (Cheddar Cheese [Milk, Cheese Cultures, Salt, Enzymes (Microbial)], Salt), Corn',
    );
    expect(outline(label.ingredients)).toEqual([
      'Seasoning(Cheddar Cheese(Milk, Cheese Cultures, Salt, Enzymes(Microbial)), Salt)',
      'Corn',
    ]);
  });

  it('reads a period printed for a comma inside brackets', () => {
    const sauce =
      'Organic Macaroni (Wheat); Cheese Sauce Mix (Whey. Buttermilk. Organic Cheddar Cheese ' +
      '[Organic Cultured Milk. Salt. Enzymes (Non-Animal)], Salt, Natural Flavor. Cultured Milk).';
    expect(outline(parseLabel(sauce).ingredients)).toEqual([
      'Organic Macaroni(Wheat)',
      'Cheese Sauce Mix(Whey, Buttermilk, Organic Cheddar Cheese(Organic Cultured Milk, Salt, ' +
        'Enzymes(Non-Animal)), Salt, Natural Flavor, Cultured Milk)',
    ]);
    const inside = (text: string) =>
      outline(parseLabel(`Filling (${text})`).ingredients[0]!.children);
    expect(inside('Ginger (Dried). Sea Salt. Garlic.')).toEqual([
      'Ginger(Dried)',
      'Sea Salt',
      'Garlic',
    ]);
    expect(inside('Red 3. Green 3. Vitamin B12. *Sugar')).toEqual([
      'Red 3',
      'Green 3',
      'Vitamin B12',
      'Sugar',
    ]);
    expect(inside('Sugar. Contains 2% or less of: Salt, Yeast')).toEqual([
      'Sugar',
      'Salt',
      'Yeast',
    ]);
  });

  it("doesn't take what follows such a period as part of a purpose", () => {
    // The gelatin was read as part of "to prevent caking", so the answer was Yes.
    const coating = parseLabel('Coating (Corn Starch to prevent caking. Gelatin, Salt)');
    expect(outline(coating.ingredients)).toEqual(['Coating(Corn Starch, Gelatin, Salt)']);
    expect(coating.ingredients[0]!.children[0]!.purpose).toBe('to prevent caking');
  });

  it('keeps initials, abbreviations and numbers inside brackets whole', () => {
    for (const text of [
      'L. Acidophilus',
      'Lactobacillus Delbrueckii Subsp. Bulgaricus',
      'Vit. B6',
      'Org. Cane Sugar',
      'Mono. and Diglycerides',
      'FD&C Red No. 40',
      'FD&C Red. No. 40',
      'F.D. & C. Yellow',
      'Vinegar 3. 5%',
    ]) {
      expect(outline(parseLabel(`Filling (${text}, Salt)`).ingredients)).toEqual([
        `Filling(${text}, Salt)`,
      ]);
    }
  });

  it("doesn't let a period turn a whole list into options or a partial list", () => {
    const sub = (text: string) => parseLabel(text).ingredients[0]!;
    // The honey is an option to the sugar, not to the milk.
    const coating = sub('Coating (Milk, Sugar. and/or Honey)');
    expect(coating.childrenAreAlternatives).toBe(false);
    expect(outline(coating.children)).toEqual(['Milk', 'Sugar. and/or Honey(Sugar | Honey)']);
    expect(outline(sub('Cheese (Milk, Enzymes. Contains Milk)').children)).toEqual([
      'Milk',
      'Enzymes. Contains Milk',
    ]);
    // Nothing is set aside as a note that could hide an ingredient.
    expect(outline(sub('Filling (Vinegar. Diluted with water and gelatin)').children)).toEqual([
      'Vinegar. Diluted with water and gelatin',
    ]);
  });

  it('accepts semicolons as separators', () => {
    expect(outline(parseLabel('Water; Sugar; Salt').ingredients)).toEqual([
      'Water',
      'Sugar',
      'Salt',
    ]);
  });

  it('drops "and" before the last item but never splits on "and"', () => {
    const label = parseLabel('Salt, Mono- and Diglycerides, and Spices');
    expect(outline(label.ingredients)).toEqual(['Salt', 'Mono- and Diglycerides', 'Spices']);
  });

  it('skips empty items', () => {
    expect(outline(parseLabel('Salt,, Sugar, ').ingredients)).toEqual(['Salt', 'Sugar']);
  });

  it('tidies line breaks and extra spaces from OCR text', () => {
    const label = parseLabel('Ingredients:\nWater,   Sugar,\n  Salt');
    expect(outline(label.ingredients)).toEqual(['Water', 'Sugar', 'Salt']);
  });

  it('accepts "Ingredients -" as a header', () => {
    expect(outline(parseLabel('ingredients - water, salt').ingredients)).toEqual(['water', 'salt']);
  });
});

describe('parseLabel: minor-ingredient headers', () => {
  it('strips "Contains 2% or less of:" and keeps the items at the top level', () => {
    const label = parseLabel('Water, Sugar, Contains 2% or less of: Salt, Citric Acid.');
    expect(outline(label.ingredients)).toEqual(['Water', 'Sugar', 'Salt', 'Citric Acid']);
    expect(label.contains).toEqual([]);
  });

  it('handles the header as its own sentence', () => {
    const label = parseLabel('WATER, CORN SYRUP. CONTAINS LESS THAN 2% OF: SALT, YEAST.');
    expect(outline(label.ingredients)).toEqual(['WATER', 'CORN SYRUP', 'SALT', 'YEAST']);
    expect(label.contains).toEqual([]);
  });

  it('handles "Less than 2% of each of the following"', () => {
    const label = parseLabel('Tomatoes, Less than 2% of each of the following: Salt, Spices');
    expect(outline(label.ingredients)).toEqual(['Tomatoes', 'Salt', 'Spices']);
  });

  it('handles a dash after the header', () => {
    const label = parseLabel('Water, Less Than 2% - Butter, Salt');
    expect(outline(label.ingredients)).toEqual(['Water', 'Butter', 'Salt']);
  });

  it('keeps section headers, with the items up to the next header as their children', () => {
    const label = parseLabel(
      'Cookies: Wheat Flour, Sugar. Vitamins and Minerals: Calcium Carbonate, Iron',
    );
    expect(label.ingredients.map((i) => [i.text, i.section ?? false])).toEqual([
      ['Cookies', true],
      ['Vitamins and Minerals', true],
    ]);
    expect(outline(label.ingredients)).toEqual([
      'Cookies(Wheat Flour, Sugar)',
      'Vitamins and Minerals(Calcium Carbonate, Iron)',
    ]);
  });

  it('keeps the ingredient when a missing comma runs it into a header', () => {
    const label = parseLabel('Salt, Kosher Rennet Crust: Water');
    expect(outline(label.ingredients)).toEqual(['Salt', 'Kosher Rennet Crust(Water)']);
  });

  it('allows marks like * and ® in a header', () => {
    const label = parseLabel('Noodles: Wheat Flour. Masala *Tastemaker®: Onion Powder, Salt');
    expect(outline(label.ingredients)).toEqual([
      'Noodles(Wheat Flour)',
      'Masala *Tastemaker®(Onion Powder, Salt)',
    ]);
  });

  it('starts a section at a header right after a closing bracket', () => {
    const label = parseLabel(
      'Tuna Ingredients: Ahi Tuna, Filtered Wood Smoke (To Promote Color Retention) Sauce Ingredients: Water, Sugar',
    );
    expect(outline(label.ingredients)).toEqual([
      'Tuna Ingredients(Ahi Tuna, Filtered Wood Smoke)',
      'Sauce Ingredients(Water, Sugar)',
    ]);
    expect(label.ingredients[0]!.children[1]!.purpose).toBe('to promote color retention');
  });

  it('reads a header like "Emulsifier:" as the purpose of the ingredient after it', () => {
    const label = parseLabel('Sugar, Emulsifier: Soy Lecithin, Acidity Regulator: Citric Acid');
    expect(label.ingredients.map((i) => [i.text, i.purpose, i.section ?? false])).toEqual([
      ['Sugar', undefined, false],
      ['Soy Lecithin', 'emulsifier', false],
      ['Citric Acid', 'acidity regulator', false],
    ]);
  });

  it('starts a new item at a percent header when the comma before it is missing', () => {
    const label = parseLabel('Palm Oil, Lactose Less Than 2% of: Whey, Salt');
    expect(outline(label.ingredients)).toEqual(['Palm Oil', 'Lactose', 'Whey', 'Salt']);
    expect(outline(parseLabel('Corn Syrup 2% or Less of Salt').ingredients)).toEqual([
      'Corn Syrup',
      'Salt',
    ]);
    // The header's own words stay with it.
    for (const header of ['Contains Less Than 2% of:', 'Contains Less Than 2% or Less of:']) {
      expect(outline(parseLabel(`Water, ${header} Salt`).ingredients), header).toEqual([
        'Water',
        'Salt',
      ]);
    }
  });

  it('reads a percentage written as a word', () => {
    const label = parseLabel('Wheat Flour, Less Than Two Percent of the Following: Salt, Yeast');
    expect(outline(label.ingredients)).toEqual(['Wheat Flour', 'Salt', 'Yeast']);
  });

  it('handles a header without a colon', () => {
    const label = parseLabel('Water, Contains 2% Or Less Of Salt, Sugar');
    expect(outline(label.ingredients)).toEqual(['Water', 'Salt', 'Sugar']);
  });
});

describe('parseLabel: options ("and/or", "or", "one or more of")', () => {
  it('reads "and/or" inside parentheses as options', () => {
    const label = parseLabel('Vegetable Oil (Canola and/or Sunflower Oil), Salt');
    expect(outline(label.ingredients)).toEqual(['Vegetable Oil(Canola | Sunflower Oil)', 'Salt']);
  });

  it('reads "contains one or more of the following" as options', () => {
    const label = parseLabel(
      'Vegetable Oil (Contains One or More of the Following: Canola Oil, Soybean Oil, Palm Oil)',
    );
    expect(outline(label.ingredients)).toEqual([
      'Vegetable Oil(Canola Oil | Soybean Oil | Palm Oil)',
    ]);
    for (const header of [
      'Containing One or More of the Following:',
      'Contains One or More of the Followings:',
    ]) {
      expect(
        outline(parseLabel(`Vegetable Oil (${header} Canola Oil, Palm Oil)`).ingredients),
        header,
      ).toEqual(['Vegetable Oil(Canola Oil | Palm Oil)']);
    }
  });

  it('reads "may contain one or more of" inside parentheses as options, not a warning', () => {
    const label = parseLabel(
      'Vegetable Oil (May Contain One or More of the Following: Canola Oil, Soybean Oil)',
    );
    expect(outline(label.ingredients)).toEqual(['Vegetable Oil(Canola Oil | Soybean Oil)']);
    expect(label.mayContain).toEqual([]);
  });

  it('reads an Oxford "or" list inside parentheses as options', () => {
    const label = parseLabel('Vegetable Oil (Canola, Sunflower, or Soybean Oil)');
    expect(outline(label.ingredients)).toEqual(['Vegetable Oil(Canola | Sunflower | Soybean Oil)']);
  });

  it('reads a top-level "and/or" as one ingredient with options', () => {
    const label = parseLabel('Flour, Lard and/or Soybean Oil, Salt');
    expect(outline(label.ingredients)).toEqual([
      'Flour',
      'Lard and/or Soybean Oil(Lard | Soybean Oil)',
      'Salt',
    ]);
    expect(label.warnings).toEqual([]);
  });

  it('warns when an "or" list at the top level has no clear boundaries', () => {
    const label = parseLabel('Flour, Canola Oil, or Soybean Oil');
    expect(outline(label.ingredients)).toEqual(['Flour', 'Canola Oil', 'Soybean Oil']);
    expect(label.warnings).toEqual(['an "or" list at the top level was treated as all present']);
  });
});

describe('parseLabel: parentheticals that are not sub-ingredients', () => {
  it('records purposes instead of children', () => {
    const label = parseLabel(
      'Annatto (Color), Citric Acid (Preservative), BHT (to preserve freshness), ' +
        'Vegetable Juice (for Color), Cocoa (Processed with Alkali), Ascorbic Acid (Dough Conditioner)',
    );
    expect(label.ingredients.map((i) => [i.text, i.purpose, i.children.length])).toEqual([
      ['Annatto', 'color', 0],
      ['Citric Acid', 'preservative', 0],
      ['BHT', 'to preserve freshness', 0],
      ['Vegetable Juice', 'for color', 0],
      ['Cocoa', 'processed with alkali', 0],
      ['Ascorbic Acid', 'dough conditioner', 0],
    ]);
  });

  it('reads "as preservatives" and "if colored" as purposes', () => {
    const label = parseLabel(
      'Potassium Sorbate and Sodium Benzoate (As Preservatives), Annatto Color [If Colored]',
    );
    expect(label.ingredients.map((i) => [i.text, i.purpose, i.children.length])).toEqual([
      ['Potassium Sorbate and Sodium Benzoate', 'as preservatives', 0],
      ['Annatto Color', 'if colored', 0],
    ]);
  });

  it('reads purposes written without brackets', () => {
    const label = parseLabel(
      'Silicon Dioxide Added to Prevent Caking, Calcium Propionate as Preservatives, ' +
        'Natamycin (A Natural Mold Inhibitor), Ferrous Gluconate Added to Stabilize Color',
    );
    expect(label.ingredients.map((i) => [i.text, i.purpose])).toEqual([
      ['Silicon Dioxide', 'added to prevent caking'],
      ['Calcium Propionate', 'as preservatives'],
      ['Natamycin', 'a natural mold inhibitor'],
      ['Ferrous Gluconate', 'added to stabilize color'],
    ]);
  });

  it('reads "added to packaging" as a purpose', () => {
    const label = parseLabel('Folic Acid, Vitamin B12. BHT added to packaging for freshness.');
    expect(label.ingredients.map((i) => [i.text, i.purpose])).toEqual([
      ['Folic Acid', undefined],
      ['Vitamin B12', undefined],
      ['BHT', 'added to packaging for freshness'],
    ]);
  });

  it('keeps a dilution note with its vinegar', () => {
    const label = parseLabel('Apple Cider Vinegar, Diluted With Water to 5% Acidity, Salt');
    expect(label.ingredients.map((i) => [i.text, i.purpose])).toEqual([
      ['Apple Cider Vinegar', 'diluted with water to 5% acidity'],
      ['Salt', undefined],
    ]);
    expect(parseLabel('Vinegar (Diluted With Water to 5% Acidity)').ingredients[0]?.purpose).toBe(
      'diluted with water to 5% acidity',
    );
  });

  it('ignores percentages, including decimals', () => {
    const label = parseLabel('Tomatoes (40%), Apple Juice (2.5%), Salt');
    expect(outline(label.ingredients)).toEqual(['Tomatoes', 'Apple Juice', 'Salt']);
    // European labels write decimals with a comma.
    expect(outline(parseLabel('Wheat Malt (8,8%), Salt').ingredients)).toEqual([
      'Wheat Malt',
      'Salt',
    ]);
  });

  it('reads INS and E-number variants like "501(i)" as the number', () => {
    const label = parseLabel('Acidity Regulators (501(i) & 500 (ii)) and Humectant (451(i))');
    expect(outline(label.ingredients)).toEqual([
      'Acidity Regulators and Humectant(501 & 500, 451)',
    ]);
  });

  it('reads the variants without brackets too, as Indian labels print them', () => {
    const label = parseLabel('Raising Agents (INS 500ii, INS 503 ii), Calcium Carbonate (E170i)');
    expect(outline(label.ingredients)).toEqual([
      'Raising Agents(INS 500, INS 503)',
      'Calcium Carbonate(E170)',
    ]);
    expect(outline(parseLabel('Leavening (500ii & 503 ii)').ingredients)).toEqual([
      'Leavening(500 & 503)',
    ]);
    // Only an additive number: after "INS" or "E", or where an item starts.
    expect(outline(parseLabel('Salt 500ii, Sugar').ingredients)).toEqual(['Salt 500ii', 'Sugar']);
    // The list starts after any spacing, as the label fingerprint sees it.
    expect(outline(parseLabel('\n 500ii, Sugar').ingredients)).toEqual(['500', 'Sugar']);
    // A lone "I" after a space isn't a variant, and nor is a longer number.
    expect(
      outline(parseLabel('Vitamin D3 (400 I.U. per serving), Water (12000ii)').ingredients),
    ).toEqual(['Vitamin D3(400 I.U. per serving)', 'Water(12000ii)']);
  });

  it('keeps sources and synonyms as children, dropping "from" and "as"', () => {
    const label = parseLabel(
      'Lecithin (from Soy), Vitamin A (as Retinyl Palmitate), Ascorbic Acid (Vitamin C)',
    );
    expect(outline(label.ingredients)).toEqual([
      'Lecithin(Soy)',
      'Vitamin A(Retinyl Palmitate)',
      'Ascorbic Acid(Vitamin C)',
    ]);
  });
});

describe('parseLabel: statements', () => {
  it('reads "May contain" warnings', () => {
    const label = parseLabel('Sugar, Cocoa Butter. May contain peanuts, tree nuts and eggs.');
    expect(outline(label.ingredients)).toEqual(['Sugar', 'Cocoa Butter']);
    expect(label.mayContain).toEqual(['peanuts', 'tree nuts', 'eggs']);
  });

  it('reads facility and shared-equipment statements', () => {
    const facility = parseLabel(
      'Oats. Manufactured in a facility that also processes peanuts and soy.',
    );
    expect(facility.mayContain).toEqual(['peanuts', 'soy']);
    const equipment = parseLabel('Oats. Made on shared equipment with milk and eggs.');
    expect(equipment.mayContain).toEqual(['milk', 'eggs']);
    expect(outline(equipment.ingredients)).toEqual(['Oats']);
    expect(parseLabel('Oats. Made in a facility that makes peanut butter.').mayContain).toEqual([
      'peanut butter',
    ]);
  });

  it('keeps a facility statement that warns about nothing as a note, not a warning', () => {
    for (const statement of [
      'Made in a peanut-free facility.',
      'Made in a facility free of peanuts and tree nuts.',
      'Made in a facility that does not process peanuts.',
      'Made in a facility that never processes peanuts.',
      'Made on equipment not shared with milk.',
      'Made in a facility with no peanuts.',
      'Packaged in a facility.',
    ]) {
      const label = parseLabel(`Oats, salt. ${statement}`);
      expect(label.mayContain, statement).toEqual([]);
      expect(label.notes, statement).toHaveLength(1);
      expect(outline(label.ingredients), statement).toEqual(['Oats', 'salt']);
    }
    expect(
      parseLabel('Oats. Made in a gluten-free facility that also processes milk.').mayContain,
    ).toEqual(['milk']);
  });

  it('doesn\'t end a sentence at "No." before a number', () => {
    const label = parseLabel('Sugar, FD&C Red No. 40, Yellow No. 5. Contains: Milk.');
    expect(outline(label.ingredients)).toEqual(['Sugar', 'FD&C Red No. 40', 'Yellow No. 5']);
    expect(label.contains).toEqual(['Milk']);
  });

  it('finds an allergen statement with no period before it', () => {
    const label = parseLabel('Water, Sugar CONTAINS: MILK');
    expect(outline(label.ingredients)).toEqual(['Water', 'Sugar']);
    expect(label.contains).toEqual(['MILK']);
  });

  it('reads "CONTAINS ... INGREDIENTS" as the allergens it names', () => {
    expect(parseLabel('Oats, Milk. CONTAINS WHEAT INGREDIENTS.').contains).toEqual(['WHEAT']);
    expect(
      parseLabel('Oats, Milk. CONTAINS WHEAT, ALMOND, SOY AND MILK INGREDIENTS.').contains,
    ).toEqual(['WHEAT', 'ALMOND', 'SOY', 'MILK']);
  });

  it('finds a statement in capitals printed after a footnote, with no period between them', () => {
    const label = parseLabel(
      'Corn Flour, Niacinamide*, Folic Acid*. *One of the B vitamins CONTAINS PEANUT INGREDIENTS.',
    );
    expect(outline(label.ingredients)).toEqual(['Corn Flour', 'Niacinamide', 'Folic Acid']);
    expect(label.notes).toEqual(['*One of the B vitamins']);
    expect(label.contains).toEqual(['PEANUT']);
  });

  it('keeps "CONTAINS" in a list of minor ingredients as part of the list', () => {
    const label = parseLabel('WATER, SUGAR CONTAINS LESS THAN 2% OF SALT, CITRIC ACID');
    expect(outline(label.ingredients)).toEqual(['WATER', 'SUGAR', 'SALT', 'CITRIC ACID']);
    expect(label.contains).toEqual([]);
  });

  it('drops the "and" an Oxford comma leaves before the last allergen', () => {
    const label = parseLabel(
      'Peanuts. MADE IN A FACILITY THAT PROCESSES PEANUTS, TREE NUTS, SESAME, AND SOY.',
    );
    expect(label.mayContain).toEqual(['PEANUTS', 'TREE NUTS', 'SESAME', 'SOY']);
  });

  it('reads "Allergens:" and keeps bracketed detail whole', () => {
    const label = parseLabel('Granola. Allergens: Tree Nuts (Almonds, Cashews), Milk & Soy.');
    expect(label.contains).toEqual(['Tree Nuts (Almonds, Cashews)', 'Milk', 'Soy']);
  });

  it('keeps "Contains no ..." claims out of the allergens', () => {
    const label = parseLabel('Water, Salt. Contains no artificial colors.');
    expect(label.contains).toEqual([]);
    expect(label.notes).toEqual(['Contains no artificial colors']);
  });

  it('removes footnote marks from names and keeps the footnote', () => {
    const label = parseLabel('Organic Cane Sugar*, Organic Oats*, Salt. *Organic.');
    expect(outline(label.ingredients)).toEqual(['Organic Cane Sugar', 'Organic Oats', 'Salt']);
    expect(label.notes).toEqual(['*Organic']);
  });

  it('reads "May contains", a common misprint, as a warning', () => {
    const label = parseLabel('Wheat Flour, Salt. May contains traces of sesame, egg and soya.');
    expect(outline(label.ingredients)).toEqual(['Wheat Flour', 'Salt']);
    expect(label.mayContain).toEqual(['sesame', 'egg', 'soya']);
  });

  it('reads an "Allergen Note:" statement', () => {
    const label = parseLabel('Wheat Flour, Peanut Protein. Allergen Note: Contains Wheat & Nut.');
    expect(label.contains).toEqual(['Wheat', 'Nut']);
    expect(parseLabel('Oats. Allergy Advice: Milk, Soy.').contains).toEqual(['Milk', 'Soy']);
  });

  it('keeps where the ingredients come from out of the list', () => {
    const label = parseLabel('Wheat Flour, Salt. Flour and malt: origin France; herbs EU/non-EU.');
    expect(outline(label.ingredients)).toEqual(['Wheat Flour', 'Salt']);
    expect(label.notes).toEqual(['Flour and malt: origin France; herbs EU/non-EU']);
    const eu = parseLabel('Oats, Sugar. EU/non-EU Agriculture. Organic: Non-EU agriculture.');
    expect(outline(eu.ingredients)).toEqual(['Oats', 'Sugar']);
    expect(eu.notes).toEqual(['EU/non-EU Agriculture', 'Organic: Non-EU agriculture']);
  });

  it('reads an origin statement with a list in it as a list', () => {
    const label = parseLabel('Water. EU Agriculture, Gelatin.');
    expect(outline(label.ingredients)).toEqual(['Water', 'EU Agriculture', 'Gelatin']);
    expect(label.notes).toEqual([]);
  });

  it('reads a list that mentions EU agriculture inside it as a list, not a note', () => {
    const label = parseLabel('Water, Salt. Gelatin, Cocoa (EU Agriculture).');
    expect(outline(label.ingredients)).toEqual([
      'Water',
      'Salt',
      'Gelatin',
      'Cocoa(EU Agriculture)',
    ]);
    expect(label.notes).toEqual([]);
  });

  it('reads where a product or ingredient comes from as a note, wherever the list prints it', () => {
    const cashews = parseLabel(
      'Cashews R/S (Cashews [Product of Brazil, India, Tanzania, Vietnam], Peanut Oil, Salt)',
    );
    expect(outline(cashews.ingredients)).toEqual(['Cashews R/S(Cashews, Peanut Oil, Salt)']);
    expect(cashews.notes).toEqual(['Product of Brazil, India, Tanzania, Vietnam']);

    const nibs = parseLabel('Cacao nibs*, Product of Dominican Republic, Peru.');
    expect(outline(nibs.ingredients)).toEqual(['Cacao nibs']);
    expect(nibs.notes).toEqual(['Product of Dominican Republic, Peru']);

    for (const [text, note] of [
      ['Pecans. Made in U.S.A.', 'Made in U.S.A'],
      ['Rice. Country of origin: India, Vietnam.', 'Country of origin: India, Vietnam'],
      ['Pasta. Imported from Italy.', 'Imported from Italy'],
      ['Shrimp. Product of USA or Mexico.', 'Product of USA or Mexico'],
      ['Cocoa. Product of Trinidad and Tobago.', 'Product of Trinidad and Tobago'],
    ]) {
      const label = parseLabel(text!);
      expect(label.ingredients, text).toHaveLength(1);
      expect(label.notes, text).toEqual([note]);
    }
  });

  it("ends an origin note at the first item that isn't a country", () => {
    const label = parseLabel('Sheep milk cheese, Product of France, rice flour.');
    expect(outline(label.ingredients)).toEqual(['Sheep milk cheese', 'rice flour']);
    expect(label.notes).toEqual(['Product of France']);
    const imported = parseLabel('Pecorino (imported from Italy, aged 9 months, sheep milk, salt)');
    expect(outline(imported.ingredients)).toEqual(['Pecorino(aged 9 months, sheep milk, salt)']);
  });

  it('keeps a section going past a plain origin note, and ends it at one that looks like a header', () => {
    // A checked rule can apply within a section, so what follows the note stays in it.
    const coating = parseLabel('Rice Flour Coating: Salt, Product of France, Artificial Flavors');
    expect(outline(coating.ingredients)).toEqual(['Rice Flour Coating(Salt, Artificial Flavors)']);
    const filling = parseLabel('Filling: Salt, Sugar, Country of origin: India, Pork');
    expect(outline(filling.ingredients)).toEqual(['Filling(Salt, Sugar)', 'Pork']);
  });

  it('reads a country that is also a food as a place only straight after the origin phrase', () => {
    const apricots = parseLabel('Apricots (Product of Turkey), Sugar');
    expect(outline(apricots.ingredients)).toEqual(['Apricots', 'Sugar']);
    expect(apricots.notes).toEqual(['Product of Turkey']);
    // On its own after a note, "Turkey" stays an ingredient: a wrong No, never a hidden one.
    const cocoa = parseLabel('Cocoa. Product of USA, Turkey.');
    expect(outline(cocoa.ingredients)).toEqual(['Cocoa', 'Turkey']);
    expect(cocoa.notes).toEqual(['Product of USA']);
  });

  it('leaves look-alikes of an origin note as they are', () => {
    const casing = parseLabel('Pork, Salt. Packed in natural pork casing.');
    expect(outline(casing.ingredients)).toEqual(['Pork', 'Salt', 'Packed in natural pork casing']);
    expect(casing.notes).toEqual([]);
    const gelatin = parseLabel('Gelatin (product of animal origin), Sugar');
    expect(outline(gelatin.ingredients)).toEqual(['Gelatin(product of animal origin)', 'Sugar']);
    expect(gelatin.notes).toEqual([]);
    const facility = parseLabel('Oats. Made in a facility that processes peanuts.');
    expect(facility.mayContain).toEqual(['peanuts']);
    expect(facility.notes).toEqual([]);
  });

  it('reads "X is used as a processing aid" as an ingredient and what it\'s for', () => {
    const label = parseLabel(
      'Dried Cranberries (Sugar, Cranberries). Refined Sunflower Oil Is Used as a Processing Aid.',
    );
    expect(outline(label.ingredients)).toEqual([
      'Dried Cranberries(Sugar, Cranberries)',
      'Refined Sunflower Oil',
    ]);
    expect(label.ingredients[1]!.purpose).toBe('as a processing aid');
  });
});

describe('parseLabel: damaged text', () => {
  it('closes an unclosed bracket at the end and warns', () => {
    const label = parseLabel('Cheese (milk, salt, Whey');
    expect(outline(label.ingredients)).toEqual(['Cheese(milk, salt, Whey)']);
    expect(label.warnings).toEqual(['1 unclosed bracket']);
    expect(label.structureProblems).toEqual([{ kind: 'unclosed_bracket', count: 1 }]);
  });

  it('ignores an extra closing bracket and warns', () => {
    const label = parseLabel('Salt), Sugar');
    expect(outline(label.ingredients)).toEqual(['Salt', 'Sugar']);
    expect(label.warnings).toEqual(['extra ")" at position 5']);
    expect(label.structureProblems).toEqual([{ kind: 'extra_bracket', bracket: ')', position: 5 }]);
  });

  it('reads a closing bracket of the wrong kind as closing the open one, and warns', () => {
    const label = parseLabel('Water, Salt (Sugar]');
    expect(outline(label.ingredients)).toEqual(['Water', 'Salt(Sugar)']);
    expect(label.warnings).toEqual(['"]" at position 19 closes "("']);
    expect(label.structureProblems).toEqual([
      { kind: 'mismatched_bracket', opened: '(', closed: ']', position: 19 },
    ]);
    // Matching kinds, however deeply nested, are fine.
    expect(parseLabel('Flour [Wheat (Grain {Whole})], Salt').structureProblems).toEqual([]);
    expect(parseLabel('Cheese [Milk (Cow), Salt), Water').structureProblems).toEqual([
      { kind: 'mismatched_bracket', opened: '[', closed: ')', position: 25 },
    ]);
  });

  it('only counts a stray bracket in the ingredients as a structure problem', () => {
    // Text set aside as a warning, a footnote or the allergen statement hides no ingredient.
    for (const text of [
      'Water, Salt. May contain milk (',
      'Water, Salt. Made in a facility that also processes eggs].',
      'Water, Salt*. *Organic (',
      'Water, Salt. Contains: Soy (',
    ]) {
      const label = parseLabel(text);
      expect(label.structureProblems, text).toEqual([]);
      expect(label.warnings, text).toHaveLength(1);
    }
    expect(parseLabel('Water, Salt). May contain milk.').structureProblems).toEqual([
      { kind: 'extra_bracket', bracket: ')', position: 12 },
    ]);
    // A bracket before the warning keeps the sentence from ending, so the warning is in the list.
    expect(parseLabel('Water, Salt (Sea Salt. May contain milk').structureProblems).toEqual([
      { kind: 'unclosed_bracket', count: 1 },
    ]);
  });

  it('notes when a bracket in a warning or footnote swallowed what may be ingredients', () => {
    // Without the bracket, the warning would end before "Gelatin".
    for (const text of [
      'Water, Salt. May contain milk (and eggs. Gelatin, Sugar',
      'Water, Salt. May contain milk (and eggs. Gelatin, Sugar).',
      'Water, Salt. May contain milk [and eggs. Gelatin, Sugar)',
    ]) {
      const label = parseLabel(text);
      expect(outline(label.ingredients), text).toEqual(['Water', 'Salt']);
      expect(label.structureProblems, text).toEqual([{ kind: 'statement_runs_on', position: 42 }]);
    }
    const footnote = parseLabel('Water, Salt*. *Organic.) Gelatin.');
    expect(footnote.structureProblems).toEqual([{ kind: 'statement_runs_on', position: 26 }]);
    expect(footnote.warnings).toEqual([
      'extra ")" at position 24',
      'a bracket hides where a statement ends, at position 26',
    ]);
    // What it swallowed is another statement, not ingredients.
    expect(
      parseLabel('Water, Salt. May contain milk (made in a facility that also processes eggs).')
        .structureProblems,
    ).toEqual([]);
  });

  it('records every bracket problem, but not an "or" list it read as all present', () => {
    const label = parseLabel('Salt], Sugar (Cane (Beet');
    expect(label.structureProblems).toEqual([
      { kind: 'extra_bracket', bracket: ']', position: 5 },
      { kind: 'unclosed_bracket', count: 2 },
    ]);
    expect(label.warnings).toEqual(['extra "]" at position 5', '2 unclosed brackets']);
    // Reading the options as all present can only make a verdict stricter.
    expect(parseLabel('Flour, Canola Oil, or Soybean Oil').structureProblems).toEqual([]);
  });

  it('returns nothing for empty text', () => {
    expect(parseLabel('   ')).toEqual({
      ingredients: [],
      contains: [],
      mayContain: [],
      notes: [],
      warnings: [],
      structureProblems: [],
    });
  });
});
