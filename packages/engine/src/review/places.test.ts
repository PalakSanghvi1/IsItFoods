import { describe, expect, it } from 'vitest';
import { knowledgeBase } from '../knowledge-base';
import { matchLabel } from '../matcher/match-label';
import { parseLabel } from '../parser/parse-label';
import { labelPlaces, placeRefs, readingFits } from './places';

const placesOf = (text: string) =>
  labelPlaces(matchLabel(parseLabel(text), knowledgeBase), knowledgeBase);
const LIST = 'Glycerin, cheese (milk, cultures, salt, enzymes), whey.';
const list = { fingerprint: 'v2:one' };

/** A stored check whose one fact is about the place with this number. */
const check = (place: number, recorded?: ReturnType<typeof placesOf>) => ({
  reading: { facts: [{ place }] },
  ...(recorded && { places: placeRefs(recorded) }),
  checkedWith: { release: 'release-1', list },
});

describe('readingFits', () => {
  const places = placesOf(LIST);
  const enzymes = places.find((p) => p.ingredient === 'enzymes')!.number;

  it('is true when the numbers still mean the same places', () => {
    expect(readingFits(check(enzymes, places), places, list, 'release-2')).toBe(true);
    const longer = placesOf(`${LIST.slice(0, -1)}, natural flavors.`);
    expect(readingFits(check(enzymes, places), longer, { fingerprint: 'v2:two' }, 'r2')).toBe(true);
  });

  it('is false when a number has gone to another ingredient, or nothing', () => {
    const moved = placesOf('Cheese (milk, cultures, salt, enzymes), whey, glycerin.');
    expect(moved.find((p) => p.number === enzymes)!.ingredient).not.toBe('enzymes');
    expect(readingFits(check(enzymes, places), moved, list, 'release-1')).toBe(false);
    expect(readingFits(check(enzymes, places), placesOf('Salt.'), list, 'release-1')).toBe(false);
    expect(readingFits(check(99, places), places, list, 'release-1')).toBe(false);
  });

  it('takes a check that didn’t record its places only for the same list and release', () => {
    expect(readingFits(check(enzymes), places, list, 'release-1')).toBe(true);
    expect(readingFits(check(enzymes), places, list, 'release-2')).toBe(false);
    expect(readingFits(check(enzymes), places, { fingerprint: 'v2:two' }, 'release-1')).toBe(false);
  });

  it('is always true when nothing points at a place', () => {
    const none = { ...check(1), reading: { facts: [] } };
    expect(readingFits(none, places, { fingerprint: 'v2:two' }, 'release-2')).toBe(true);
    expect(readingFits({ ...none, reading: null }, places, list, 'release-2')).toBe(true);
  });
});
