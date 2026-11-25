import { describe, expect, it } from 'vitest';

import { buildRelease, readRelease } from '../release/release';
import { knowledgeBase as kb, validateKnowledgeBase } from '.';
import { sourceAnswers } from './source-answers';
import type { KnowledgeBase } from './types';

/** An ingredient's answers as the form shows them: "text / detail". */
function answers(id: string, from: KnowledgeBase = kb): string[] {
  const entry = from.ingredients.find((i) => i.id === id)!;
  return sourceAnswers(entry, from).map((a) => (a.detail ? `${a.text} / ${a.detail}` : a.text));
}

const ambiguous = kb.ingredients.filter((i) => (i.mayComeFrom ?? []).length > 0);

describe('sourceAnswers', () => {
  it('answers in plain words, one for each place it can come from, in the database’s order', () => {
    expect(answers('glycerin')).toEqual([
      'Plants',
      'Animals (meat, fish, bones or fat)',
      'Made in a lab, or from minerals',
    ]);
    const entry = kb.ingredients.find((i) => i.id === 'glycerin')!;
    expect(sourceAnswers(entry, kb).map((a) => a.category)).toEqual(entry.mayComeFrom);
  });

  it('leaves narrower answers out of a broad one beside them', () => {
    expect(answers('modified_starch')).toEqual([
      'Plants, but not roots, bulbs, tubers or sprouts',
      'Roots, bulbs, tubers or sprouts, like onion, garlic or potato',
    ]);
    // Onion powder is a dried root too, but not one of the dried root spices.
    expect(answers('natural_color').slice(0, 3)).toEqual([
      'Only plants, but not roots, bulbs, tubers, sprouts or dried root spices',
      'Only roots, bulbs, tubers or sprouts, like onion, garlic or potato, but not dried ginger or turmeric',
      'Only dried root spices, like ginger or turmeric',
    ]);
    expect(answers('vitamin_d2')).toEqual(['Yeast', 'Mushrooms or other fungi, but not yeast']);
    expect(answers('amino_acids')[1]).toBe(
      'Made in a lab, or from minerals / With no fermentation',
    );
    // "Vegan" or "non-animal" enzymes can still be microbial.
    expect(answers('enzymes')[2]).toBe('Plants / With no fermentation');
  });

  it('says "Only" for what can hold several at once, as a claim means', () => {
    // Vegetable oil in refried beans doesn't rule out lard.
    expect(answers('refried_beans')).toEqual([
      'Only plants, but not roots, bulbs, tubers or sprouts',
      'Only roots, bulbs, tubers or sprouts, like onion, garlic or potato',
      'Only animals (meat, fish, bones or fat)',
    ]);
    expect(answers('caramel')).toEqual([
      'Only plants, but not beets / With no animal products used in processing',
      'Only milk, but not butter',
      'Only butter',
      'Only sugar beets',
      'Only plants processed with something from animals, like bone char',
    ]);
    expect(answers('artificial_flavors')[0]).toBe(
      'Only made in a lab, or from minerals / With no alcohol',
    );
    const contained = kb.categories.flatMap((c) => c.asContained ?? []);
    for (const entry of ambiguous.filter((i) => i.mixture || i.composite)) {
      for (const answer of sourceAnswers(entry, kb)) {
        const own = entry.sourceAnswers?.[answer.category] !== undefined;
        const ok = own || contained.includes(answer.text) || answer.text.startsWith('Only ');
        expect(ok, `${entry.id}: ${answer.text}`).toBe(true);
      }
    }
  });

  it('asks only what someone could know about a mixture that could hold many things', () => {
    const meat = 'It has meat, fish, gelatin or animal fat in it';
    expect(answers('natural_flavors')).toEqual([
      'Only plants / No roots, bulbs, tubers, sprouts, mushrooms, yeast, alcohol or fermentation',
      meat,
    ]);
    expect(answers('seasoning')).toEqual([
      'Only plants / No roots, bulbs, tubers, sprouts, yeast, mushrooms or fermentation',
      meat,
    ]);
    for (const id of ['sauce', 'base']) {
      expect(answers(id)).toEqual([
        'Only plants / No roots, bulbs, tubers, sprouts, many-seeded foods, added cultures, yeast, mushrooms, fermentation or alcohol',
        meat,
      ]);
    }
    expect(answers('bread')).toEqual([
      'Only plants / No yeast, fermentation, added cultures or animal products used in processing',
      meat,
    ]);
    expect(answers('filled_pasta')).toEqual([
      'Only plants / No roots, bulbs, tubers, sprouts, many-seeded foods, added cultures, mushrooms, yeast or fermentation',
      meat,
    ]);
    expect(answers('coating')).toEqual([
      'Only plants / No added cultures or animal products used in processing',
      meat,
      'It has shellac, carmine or another part of an insect in it',
    ]);
    expect(answers('vitamins_unspecified')).toEqual([
      'Only made in a lab, or from minerals / No fermentation',
      'Only plants / No fermentation, yeast or mushrooms',
      meat,
    ]);
    const short = ambiguous.filter((i) => sourceAnswers(i, kb).length < i.mayComeFrom!.length);
    expect(short.map((i) => i.id)).toEqual([
      'natural_flavors',
      'seasoning',
      'vitamins_unspecified',
      'sauce',
      'base',
      'bread',
      'filled_pasta',
      'coating',
    ]);
  });

  it('claims that a mixture has something only when that settles it for every diet', () => {
    const contained = kb.categories.filter((c) => c.asContained !== undefined);
    expect(contained.map((c) => c.id)).toEqual(['slaughter', 'insect']);
    // A diet that could allow it: the answer isn't offered, even if the data says so.
    const allowing: KnowledgeBase = {
      ...kb,
      diets: kb.diets.map((d) => ({ ...d, excluded: d.excluded.filter((c) => c !== 'slaughter') })),
    };
    expect(answers('natural_flavors', allowing)).toHaveLength(1);
    expect(validateKnowledgeBase(allowing)).toContain(
      'category slaughter: asContained, but a diet can allow it',
    );
    for (const { id } of ambiguous) {
      const entry = kb.ingredients.find((i) => i.id === id)!;
      const texts = contained.map((c) => c.asContained);
      for (const answer of sourceAnswers(entry, kb).filter((a) => texts.includes(a.text))) {
        for (const diet of kb.diets) expect(diet.excluded, id).toContain(answer.category);
      }
    }
  });

  it('uses an ingredient’s own answers where the category’s words would say too little', () => {
    expect(answers('cheese')).toEqual([
      'Made with animal rennet',
      'Made with microbial rennet',
      'Made with plant rennet',
    ]);
    expect(answers('whey')).toEqual([
      'Cheese made with animal rennet',
      // As the pre-check reads it too: microbial, vegetable or no rennet.
      'Cheese made without animal rennet',
    ]);
    // All lactose is from milk, so "Milk" alone would answer nothing.
    expect(answers('lactose')).toEqual([
      'Cheese made with animal rennet',
      'Milk, with no animal rennet used',
    ]);
    expect(answers('dairy_product_solids')).toEqual([
      'Whey from cheese made with animal rennet',
      'Whey from cheese made without animal rennet',
      'Milk, not whey',
    ]);
    // "Cane sugar" says nothing about how it was filtered.
    expect(answers('sugar')).toEqual([
      'Sugar cane, processed without bone char',
      'Sugar beets',
      'Filtered with bone char',
    ]);
    expect(answers('cane_sugar')[0]).toBe('Processed without bone char');
  });

  it('never offers two answers that read the same', () => {
    for (const { id } of ambiguous) {
      const texts = answers(id);
      expect(new Set(texts).size, id).toBe(texts.length);
    }
  });

  it('has words for shoppers for every answer', () => {
    const labels = new Set(kb.categories.filter((c) => c.asSource === undefined).map((c) => c.id));
    for (const entry of ambiguous) {
      for (const category of entry.mayComeFrom!) {
        const own = entry.sourceAnswers?.[category];
        expect(own !== undefined || !labels.has(category), `${entry.id}: ${category}`).toBe(true);
      }
    }
  });

  it('never offers plain "Plants" beside something loose evidence could also call plant-based', () => {
    const alsoPlant = [
      'anantkay',
      'anantkay_dried',
      'beet_sugar',
      'many_seeded',
      'fungi',
      'yeast',
      'fermented',
      'cultured',
      'fermentation_additive',
      'alcohol',
      'alcohol_trace',
      'processing_aid',
    ];
    // Every other place an ingredient can come from is nothing anyone calls a plant, or is `plant`.
    const notPlant = [
      'plant',
      'slaughter',
      'egg',
      'dairy',
      'butter',
      'rennet_byproduct',
      'insect',
      'bee',
      'wool',
      'synthetic',
    ];
    const offered = new Set(ambiguous.flatMap((i) => i.mayComeFrom!));
    expect([...offered].sort()).toEqual([...alsoPlant, ...notPlant].sort());
    const checked = ambiguous.filter(
      (i) => i.mayComeFrom!.includes('plant') && i.mayComeFrom!.some((c) => alsoPlant.includes(c)),
    );
    // Those with their own answer, whose words are checked by hand.
    const own = checked.filter((i) => i.sourceAnswers?.plant !== undefined);
    expect(own.map((i) => [i.id, i.sourceAnswers!.plant])).toEqual([
      ['rennet', 'Plant rennet'],
      ['cheese', 'Made with plant rennet'],
      ['alcohol_forms', 'Made without anything from animals, like gelatin or isinglass'],
      ['sugar', 'Sugar cane, processed without bone char'],
      ['cane_sugar', 'Processed without bone char'],
      ['organic_sugar', 'Sugar cane'],
      ['sago', 'Sago palm'],
      ['fruit_unspecified', 'Fruit that isn’t many-seeded'],
      ['milk_chocolate', 'Its sugar is cane, processed without bone char'],
      ['sweet_chocolate', 'It has no milk, and its sugar is cane, processed without bone char'],
    ]);
    const composed = checked.filter((i) => !own.includes(i));
    expect(composed.length).toBeGreaterThan(20);
    for (const entry of composed) {
      const plant = sourceAnswers(entry, kb).find((a) => a.category === 'plant')!;
      for (const other of entry.mayComeFrom!.filter((c) => alsoPlant.includes(c))) {
        const category = kb.categories.find((c) => c.id === other)!;
        const exceptions = [...(category.notIn?.plant ?? []), ...(category.without?.plant ?? [])];
        expect(exceptions.length, other).toBeGreaterThan(0);
        for (const word of exceptions) {
          expect(`${plant.text} ${plant.detail ?? ''}`, `${entry.id}: ${other}`).toContain(word);
        }
      }
    }
  });

  it('falls back to the category labels of a release published before the words for shoppers', () => {
    const old: KnowledgeBase = {
      ...kb,
      categories: kb.categories.map(({ id, label }) => ({ id, label })),
      ingredients: kb.ingredients.map((i) => ({ ...i, sourceAnswers: undefined })),
    };
    expect(answers('glycerin', old)).toEqual([
      'Other plants',
      'Meat, fish & slaughter by-products',
      'Synthetic or mineral',
    ]);
    expect(readRelease(buildRelease(old, [])).problems).toEqual([]);
    // The new words reach the app as they are, under another version.
    const release = buildRelease(kb, []);
    expect(release.version).not.toBe(buildRelease(old, []).version);
    const read = readRelease(JSON.parse(JSON.stringify(release)));
    expect(read.problems).toEqual([]);
    expect(answers('cheese', read.release!.knowledgeBase)).toEqual(answers('cheese'));
  });
});

describe('validateKnowledgeBase: words for shoppers', () => {
  const withCategory = (change: object): KnowledgeBase => ({
    ...kb,
    categories: kb.categories.map((c) => (c.id === 'anantkay' ? { ...c, ...change } : c)),
  });

  it('checks the categories they name, and the texts', () => {
    expect(validateKnowledgeBase(withCategory({ notIn: { plants: ['roots'] } }))).toEqual([
      'category anantkay: unknown category "plants"',
    ]);
    expect(validateKnowledgeBase(withCategory({ without: { anantkay: ['roots'] } }))).toEqual([
      'category anantkay: takes something out of itself',
    ]);
    expect(validateKnowledgeBase(withCategory({ asSource: ' Roots' }))).toEqual([
      'category anantkay: badly spaced text " Roots"',
    ]);
    expect(validateKnowledgeBase(withCategory({ notIn: { plant: [''] } }))).toEqual([
      'category anantkay: badly spaced text ""',
    ]);
  });

  it('refuses a download whose words aren’t words', () => {
    const problems = (change: object) =>
      readRelease(JSON.parse(JSON.stringify(buildRelease(withCategory(change), [])))).problems;
    expect(problems({ without: { plant: 'alcohol' } })).toEqual([
      'category anantkay: not a list of words: "alcohol"',
    ]);
    expect(problems({ notIn: { plant: [3] } })).toEqual(['category anantkay: badly spaced text 3']);
    expect(problems({ notIn: ['plant'] })).toEqual([
      'category anantkay: not words by category: ["plant"]',
    ]);
    expect(problems({ asSource: null })).toEqual(['category anantkay: badly spaced text null']);
    const glycerin = (sourceAnswers: unknown) => ({
      ...kb,
      ingredients: kb.ingredients.map((i) => (i.id === 'glycerin' ? { ...i, sourceAnswers } : i)),
    });
    for (const bad of [false, 'Plants', null, { plant: 3 }]) {
      const release = buildRelease(glycerin(bad) as KnowledgeBase, []);
      expect(readRelease(JSON.parse(JSON.stringify(release))).problems, String(bad)).toHaveLength(
        1,
      );
    }
  });

  it('wants words for what can be a whole mixture', () => {
    expect(
      validateKnowledgeBase(withCategory({ wholeMixture: true, asSource: undefined })),
    ).toEqual(['category anantkay: wholeMixture, but no asSource']);
    expect(validateKnowledgeBase(withCategory({ wholeMixture: 'yes' }))).toEqual([
      "category anantkay: wholeMixture isn't true or false",
    ]);
    expect(validateKnowledgeBase(withCategory({ asContained: 'It has roots in it' }))).toEqual([
      'category anantkay: asContained, but a diet can allow it',
    ]);
  });

  it('allows an ingredient’s own answer only for a place it can come from', () => {
    const changed: KnowledgeBase = {
      ...kb,
      ingredients: kb.ingredients.map((i) =>
        i.id === 'glycerin' ? { ...i, sourceAnswers: { egg: 'Eggs' } } : i,
      ),
    };
    expect(validateKnowledgeBase(changed)).toEqual([
      'ingredient glycerin: an answer for "egg", which it can\'t come from',
    ]);
  });
});
