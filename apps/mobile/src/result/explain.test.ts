import { knowledgeBase as kb } from '@isitfoods/engine';
import { describe, expect, it } from 'vitest';

import {
  defaultPreferences,
  setDietEnabled,
  setOverride,
  type Preferences,
} from '../diets/preferences';
import { judgeProduct } from '../scan/product';
import {
  emailDraft,
  entryInProduct,
  headline,
  highlightLabel,
  itemReason,
  readable,
  settleSteps,
  whyItems,
} from './explain';

const CRACKERS =
  'Enriched wheat flour (wheat flour, niacin), cheese (milk, cultures, salt, enzymes), whey, ' +
  'onion powder, natural flavors, salt.';

function vegetarianAndJain(): Preferences {
  let prefs = setDietEnabled(defaultPreferences(kb), 'vegetarian', true);
  prefs = setDietEnabled(prefs, 'jain', true);
  return prefs;
}

function judge(text: string, prefs = vegetarianAndJain()) {
  const [vegetarian, jain] = judgeProduct(text, prefs, kb);
  return { vegetarian: vegetarian!, jain: jain! };
}

describe('the Why list', () => {
  it('lists what can’t be confirmed, in label order, naming what a sub-ingredient is part of', () => {
    const items = whyItems(judge(CRACKERS).vegetarian.verdict);
    expect(items.map((i) => [i.name, i.partOf, i.verdict])).toEqual([
      ['Enzymes', 'cheese', 'cant_confirm'],
      ['Whey', undefined, 'cant_confirm'],
      ['Natural flavors', undefined, 'cant_confirm'],
    ]);
  });

  it('puts what rules a product out first', () => {
    const items = whyItems(judge(CRACKERS).jain.verdict);
    expect(items[0]).toMatchObject({ name: 'Onion powder', verdict: 'no' });
    expect(items.slice(1).every((i) => i.verdict === 'cant_confirm')).toBe(true);
  });

  it('explains each one in the ingredient database’s words', () => {
    const items = whyItems(judge(CRACKERS).jain.verdict);
    expect(itemReason(items[0]!)).toBe('Contains roots, bulbs, tubers & sprouts.');
    const whey = whyItems(judge(CRACKERS).vegetarian.verdict).find((i) => i.name === 'Whey')!;
    expect(itemReason(whey)).toBe(
      'Could come from whey/lactose from animal-rennet cheese. Depends on the cheese it came ' +
        'from; acid whey (e.g. from Greek yogurt) involves no rennet.',
    );
  });

  it('says when the shopper’s override decided', () => {
    const prefs = setOverride(vegetarianAndJain(), 'vinegar', 'avoid');
    const avoided = whyItems(judge('Water, vinegar.', prefs).vegetarian.verdict);
    expect(avoided.map((i) => [i.name, i.verdict, itemReason(i)])).toEqual([
      ['Vinegar', 'no', 'You chose to always avoid it.'],
    ]);
    const allowed = whyItems(
      judge('Water, whey.', setOverride(vegetarianAndJain(), 'whey', 'allow')).vegetarian.verdict,
    );
    expect(allowed.map((i) => [i.name, i.verdict, itemReason(i)])).toEqual([
      ['Whey', 'yes', 'Allowed by your override.'],
    ]);
  });

  it('lists words that aren’t in the ingredient database', () => {
    const items = whyItems(judge('Water, zorbleberry paste.').vegetarian.verdict);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ name: 'Zorbleberry paste', verdict: 'incomplete' });
    expect(itemReason(items[0]!)).toMatch(/^Not in our ingredient database yet: /);
  });

  it('keeps "lard and/or soybean oil" as one item', () => {
    const items = whyItems(judge('Flour, lard and/or soybean oil, salt.').vegetarian.verdict);
    expect(items.map((i) => [i.name, i.verdict])).toEqual([
      ['Lard and/or soybean oil', 'cant_confirm'],
    ]);
  });
});

describe('the headline', () => {
  it('says how many ingredients can’t be confirmed', () => {
    const { vegetarian } = judge(CRACKERS);
    expect(headline('cant_confirm', whyItems(vegetarian.verdict), vegetarian.diet)).toEqual({
      title: 'Can’t confirm it’s vegetarian',
      summary:
        '3 ingredients could come from something you avoid, and nothing on file settles them.',
    });
  });

  it('names what rules it out, and says the open questions don’t matter', () => {
    const { jain } = judge(CRACKERS);
    expect(headline('no', whyItems(jain.verdict), jain.diet)).toEqual({
      title: 'Not Jain',
      summary: 'Contains onion powder.',
      alsoUncertain: 'Even if the uncertain ingredients were settled, onion powder rules this out.',
    });
  });

  it('says a product fits, and when an override let it', () => {
    const { vegetarian } = judge('Water, salt.');
    expect(headline('yes', whyItems(vegetarian.verdict), vegetarian.diet).summary).toBe(
      'Every ingredient fits your settings.',
    );
    const allowed = judge('Water, whey.', setOverride(vegetarianAndJain(), 'whey', 'allow'));
    expect(
      headline('yes', whyItems(allowed.vegetarian.verdict), allowed.vegetarian.diet).summary,
    ).toBe('Every ingredient fits your settings. Your override allowed whey.');
  });

  it('says when the list’s brackets don’t match up, which keeps it from Yes', () => {
    const { vegetarian } = judge('Water, salt (');
    expect(vegetarian.verdict.verdict).toBe('incomplete');
    expect(
      headline(
        'incomplete',
        whyItems(vegetarian.verdict),
        vegetarian.diet,
        vegetarian.verdict.reasons,
      ),
    ).toEqual({
      title: 'Can’t check every ingredient',
      summary:
        'The list’s brackets don’t match up, so part of it may be missing or misread. Check it against the package.',
    });
    const both = judge('Water, zorbleberry paste (').vegetarian;
    expect(
      headline('incomplete', whyItems(both.verdict), both.diet, both.verdict.reasons).summary,
    ).toBe(
      '1 ingredient isn’t in our ingredient database yet, so we can’t say. The list’s brackets don’t match up, so part of it may be missing or misread.',
    );
  });

  it('says how many ingredients it doesn’t know', () => {
    const { vegetarian } = judge('Water, zorbleberry paste.');
    expect(headline('incomplete', whyItems(vegetarian.verdict), vegetarian.diet)).toEqual({
      title: 'Can’t check every ingredient',
      summary: '1 ingredient isn’t in our ingredient database yet, so we can’t say.',
    });
  });
});

describe('what would settle it', () => {
  it('gives each uncertain ingredient’s "how to resolve" text once', () => {
    const steps = settleSteps(whyItems(judge(CRACKERS).vegetarian.verdict));
    expect(steps.map((s) => s.name)).toEqual(['Enzymes', 'Whey', 'Natural flavors']);
    expect(steps[1]!.howToResolve).toBe(
      'Manufacturer statement about the rennet; vegetarian certification',
    );
  });
});

describe('the email to the brand', () => {
  it('asks one question per uncertain ingredient, naming the sources the diet rules out', () => {
    const { vegetarian } = judge(CRACKERS);
    const draft = emailDraft('Cheddar Crackers', vegetarian.diet, whyItems(vegetarian.verdict))!;
    expect(draft.subject).toBe('Ingredients in Cheddar Crackers');
    expect(draft.body.split('\n')).toEqual([
      'Hi,',
      '',
      'I follow a vegetarian diet, and I’d like to know more about the ingredients in your ' +
        'Cheddar Crackers. Could you tell me:',
      '1. What is the source of the enzymes in the cheese? Could it include meat, fish & ' +
        'slaughter by-products?',
      '2. What is the source of the whey? Could it include whey/lactose from animal-rennet cheese?',
      expect.stringMatching(/^3\. What is the source of the natural flavors\? Could it include /),
      '',
      'Thank you!',
    ]);
  });

  it('has nothing to ask when nothing is uncertain', () => {
    const { vegetarian } = judge('Water, salt.');
    expect(emailDraft('Water', vegetarian.diet, whyItems(vegetarian.verdict))).toBeNull();
  });
});

describe('the highlighted ingredient list', () => {
  it('marks the ingredients that decided the verdict, and leaves the rest as printed', () => {
    expect(highlightLabel(CRACKERS, judge(CRACKERS).vegetarian.verdict)).toEqual([
      { text: 'Enriched wheat flour (wheat flour, niacin), cheese (milk, cultures, salt, ' },
      { text: 'enzymes', mark: 'cant_confirm' },
      { text: '), ' },
      { text: 'whey', mark: 'cant_confirm' },
      { text: ', onion powder, ' },
      { text: 'natural flavors', mark: 'cant_confirm' },
      { text: ', salt.' },
    ]);
  });

  it('marks a No in its own color, and keeps the printed capitals', () => {
    const text = 'WATER, ONION POWDER,   SALT.';
    const segments = highlightLabel(text, judge(text).jain.verdict);
    expect(segments).toEqual([
      { text: 'WATER, ' },
      { text: 'ONION POWDER', mark: 'no' },
      { text: ', SALT.' },
    ]);
  });

  it('marks "lard and/or soybean oil" as a whole', () => {
    const text = 'Flour, lard and/or soybean oil, salt.';
    expect(highlightLabel(text, judge(text).vegetarian.verdict)).toEqual([
      { text: 'Flour, ' },
      { text: 'lard and/or soybean oil', mark: 'cant_confirm' },
      { text: ', salt.' },
    ]);
  });

  it('keeps every character of the list', () => {
    const segments = highlightLabel(CRACKERS, judge(CRACKERS).jain.verdict);
    expect(segments.map((s) => s.text).join('')).toBe(CRACKERS);
  });
});

describe('one ingredient across the diets', () => {
  it('names the setting that rules out one of its sources', () => {
    const judgements = judgeProduct(CRACKERS, vegetarianAndJain(), kb);
    expect(entryInProduct('whey', judgements, kb)).toEqual([
      {
        dietId: 'vegetarian',
        name: 'Vegetarian',
        verdict: 'cant_confirm',
        settings: [
          {
            id: 'veg_avoid_rennet_byproducts',
            label: 'Avoid whey/lactose from animal-rennet cheese',
          },
        ],
        alwaysAvoided: [],
      },
      {
        dietId: 'jain',
        name: 'Jain · Standard',
        verdict: 'cant_confirm',
        settings: [
          {
            id: 'jain_avoid_rennet_byproducts',
            label: 'Avoid whey/lactose from animal-rennet cheese',
          },
        ],
        alwaysAvoided: [],
      },
    ]);
  });

  it('names what a diet always avoids', () => {
    const judgements = judgeProduct(CRACKERS, vegetarianAndJain(), kb);
    expect(entryInProduct('onion_garlic', judgements, kb)).toEqual([
      expect.objectContaining({ dietId: 'vegetarian', verdict: 'yes', alwaysAvoided: [] }),
      expect.objectContaining({
        dietId: 'jain',
        verdict: 'no',
        alwaysAvoided: ['Roots, bulbs, tubers & sprouts'],
      }),
    ]);
  });
});

describe('readable', () => {
  it('lowercases ingredients printed in capitals and capitalizes the first letter', () => {
    expect(readable('ONION POWDER')).toBe('Onion powder');
    expect(readable('natural  flavors')).toBe('Natural flavors');
    expect(readable('Vitamin D3')).toBe('Vitamin D3');
  });
});
