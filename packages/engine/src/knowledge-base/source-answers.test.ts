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
    expect(answers('modified_starch')[0]).toBe('Plants, but not roots, bulbs or sprouts');
    expect(answers('spices')[0]).toBe('Plants, but not dried roots');
    expect(answers('vitamin_d2')).toEqual(['Yeast', 'Mushrooms or other fungi, but not yeast']);
    expect(answers('natural_flavors')[0]).toBe(
      'Plants, but not roots, bulbs, sprouts, mushrooms or yeast / With no alcohol or fermentation',
    );
    expect(answers('caramel').slice(0, 2)).toEqual([
      'Plants, but not beets / With no animal products used in processing',
      'Milk, but not butter',
    ]);
    expect(answers('amino_acids')[1]).toBe('Made in a lab, or from minerals, but not by microbes');
    expect(answers('artificial_flavors')[0]).toBe(
      'Made in a lab, or from minerals / With no alcohol',
    );
    // "Vegan" or "non-animal" enzymes can still be microbial.
    expect(answers('enzymes')[2]).toBe('Plants / With no fermentation');
  });

  it('uses an ingredient’s own answers where the category’s words would say too little', () => {
    expect(answers('cheese')).toEqual([
      'Made with animal rennet',
      'Made with microbial rennet',
      'Made with plant rennet',
    ]);
    expect(answers('whey')).toEqual([
      'Cheese made with animal rennet',
      'Cheese made with microbial rennet',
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
    expect(checked.length).toBeGreaterThan(30);
    for (const entry of checked) {
      const plant = sourceAnswers(entry, kb).find((a) => a.category === 'plant')!;
      if (entry.sourceAnswers?.plant !== undefined) continue;
      expect(`${plant.text}${plant.detail ?? ''}`, entry.id).not.toBe('Plants');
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
