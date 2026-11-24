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
    // Cheese and yogurt are cultured, and milk as well.
    for (const id of ['sauce', 'base', 'filled_pasta']) {
      expect(answers(id)).toContain(
        'Only added cultures, like cultured dextrose / With no milk or long fermentation',
      );
    }
    expect(answers('coating')).toContain(
      'Only added cultures, like cultured dextrose / With no milk',
    );
    expect(answers('vitamin_d2')).toEqual(['Yeast', 'Mushrooms or other fungi, but not yeast']);
    expect(answers('amino_acids')[1]).toBe('Made in a lab, or from minerals, but not by microbes');
    // "Vegan" or "non-animal" enzymes can still be microbial.
    expect(answers('enzymes')[2]).toBe('Plants / With no fermentation');
  });

  it('says "Only" for what can hold several at once, as a claim means', () => {
    expect(answers('natural_flavors')[0]).toBe(
      'Only plants, but not roots, bulbs, tubers, sprouts, mushrooms or yeast / With no alcohol or fermentation',
    );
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
    // Vinegar and soy sauce are fermented too, so this one says what it means.
    for (const id of ['seasoning', 'sauce', 'base']) {
      expect(answers(id)).toContain('Only purified additives made by microbes, like citric acid');
    }
    for (const entry of ambiguous.filter((i) => i.mixture || i.composite)) {
      for (const answer of sourceAnswers(entry, kb)) {
        const own = entry.sourceAnswers?.[answer.category] !== undefined;
        expect(own || answer.text.startsWith('Only '), `${entry.id}: ${answer.text}`).toBe(true);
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
      'fermentation_additive',
      'alcohol',
      'alcohol_trace',
      'processing_aid',
    ];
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
        for (const word of category.notIn?.plant ?? []) {
          expect(plant.text, `${entry.id}: ${other}`).toContain(word);
        }
        for (const word of category.without?.plant ?? []) {
          expect(plant.detail, `${entry.id}: ${other}`).toContain(word);
        }
        const exceptions = [...(category.notIn?.plant ?? []), ...(category.without?.plant ?? [])];
        expect(exceptions.length, other).toBeGreaterThan(0);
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
