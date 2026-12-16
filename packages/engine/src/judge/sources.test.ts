import { describe, expect, it } from 'vitest';
import { knowledgeBase } from '../knowledge-base';
import {
  claimDirection,
  needsEvidence,
  overallDirection,
  sourceVerdict,
  type DietExclusions,
} from './sources';

const entry = (id: string) => {
  const found = knowledgeBase.ingredients.find((i) => i.id === id);
  if (!found) throw new Error(`No ingredient ${id}`);
  return found;
};
const direction = (id: string, comesFrom: string[]) =>
  claimDirection(entry(id), { comesFrom }, knowledgeBase.diets);

describe('sourceVerdict', () => {
  const excluded = new Set(['slaughter', 'egg']);

  it('is No when the ingredient always contains something excluded', () => {
    expect(sourceVerdict(['slaughter'], ['plant'], excluded)).toBe('no');
  });

  it('is No when every place it can come from is excluded', () => {
    expect(sourceVerdict([], ['slaughter', 'egg'], excluded)).toBe('no');
  });

  it("is Can't confirm when only some of them are", () => {
    expect(sourceVerdict([], ['plant', 'egg'], excluded)).toBe('cant_confirm');
  });

  it('is Yes when nothing it involves is excluded', () => {
    expect(sourceVerdict(['dairy'], ['plant'], excluded)).toBe('yes');
    expect(sourceVerdict([], [], excluded)).toBe('yes');
  });
});

describe('claimDirection', () => {
  it('whey from microbial rennet is safer for vegetarians and Jains, and not for vegans', () => {
    // Whey always contains dairy, which vegans always exclude, so nothing changes for them.
    const d = direction('whey', ['fermentation_additive']);
    expect(d.safer.sort()).toEqual(['jain', 'vegetarian']);
    // A Jain who avoids fermentation-made additives would go from Can't confirm to No.
    expect(d.stricter).toEqual(['jain']);
    expect(needsEvidence(d)).toBe(true);
    expect(overallDirection(d)).toBe('mixed');
  });

  it('whey from animal-rennet cheese is stricter for vegetarians, and mixed for Jains', () => {
    const d = direction('whey', ['rennet_byproduct']);
    expect(d.stricter.sort()).toEqual(['jain', 'vegetarian']);
    // A Jain who avoids fermentation-made additives but allows whey from animal-rennet cheese
    // would go from Can't confirm to Yes: an odd mix of settings, but one the app allows.
    expect(d.safer).toEqual(['jain']);
    expect(needsEvidence(d)).toBe(true);
  });

  it('egg lecithin is stricter for every diet, and plant lecithin safer', () => {
    const egg = direction('lecithin', ['egg']);
    expect(egg).toEqual({ safer: [], stricter: ['vegetarian', 'vegan', 'jain'] });
    expect(needsEvidence(egg)).toBe(false);
    expect(overallDirection(egg)).toBe('stricter');

    const plant = direction('lecithin', ['plant']);
    expect(plant).toEqual({ safer: ['vegetarian', 'vegan', 'jain'], stricter: [] });
    expect(needsEvidence(plant)).toBe(true);
    expect(overallDirection(plant)).toBe('safer');
  });

  it('meat in natural flavors or enzymes is stricter for every diet', () => {
    // Every diet always excludes slaughter by-products, whatever the settings.
    for (const id of ['natural_flavors', 'enzymes']) {
      const d = direction(id, ['slaughter']);
      expect(d.safer).toEqual([]);
      expect(d.stricter.sort()).toEqual(['jain', 'vegan', 'vegetarian']);
      expect(needsEvidence(d)).toBe(false);
    }
  });

  it('beet sugar is safer for vegans and stricter for strict Jains, so it needs evidence', () => {
    const d = direction('sugar', ['beet_sugar']);
    expect(d.safer).toContain('vegan');
    expect(d.stricter).toContain('jain');
    expect(needsEvidence(d)).toBe(true);
  });

  it('a claim that changes nothing needs evidence', () => {
    // Gelatin always contains slaughter by-products: no claim about it changes a verdict.
    const d = direction('gelatin', ['slaughter']);
    expect(d).toEqual({ safer: [], stricter: [] });
    expect(needsEvidence(d)).toBe(true);
    expect(overallDirection(d)).toBe('no_change');
  });

  it('a claim that names no source is neither safer nor stricter', () => {
    const d = direction('whey', []);
    expect(d).toEqual({ safer: [], stricter: [] });
    expect(needsEvidence(d)).toBe(true);
  });

  it('is also compared with the sources active rules give the ingredient', () => {
    // Against the database's list, egg lecithin can only be stricter. But where a rule says it
    // comes from slaughter by-products, egg would make it Yes for a vegetarian who eats eggs.
    const lecithin = entry('lecithin');
    const egg = { comesFrom: ['egg'] };
    const withRule = claimDirection(lecithin, egg, knowledgeBase.diets, [
      { comesFrom: ['slaughter'] },
    ]);
    expect(withRule.safer).toEqual(['vegetarian']);
    expect(needsEvidence(withRule)).toBe(true);
    // A rule that agrees with the claim changes nothing: it's still stricter than the database.
    const agreeing = claimDirection(lecithin, egg, knowledgeBase.diets, [egg]);
    expect(needsEvidence(agreeing)).toBe(false);
  });

  it('compares with every different list, however many rules say the same', () => {
    const lecithin = entry('lecithin');
    const same = Array.from({ length: 5000 }, () => ['egg']);
    const against = (ruleSources: string[][]) =>
      claimDirection(
        lecithin,
        { comesFrom: ['egg'] },
        knowledgeBase.diets,
        ruleSources.map((comesFrom) => ({ comesFrom })),
      );
    expect(against(same)).toEqual(against([['egg']]));
    expect(against(same).safer).toEqual([]);
    // The one that says something else counts, wherever it is among them.
    expect(against([...same, ['slaughter']])).toEqual(against([['slaughter']]));
    expect(against([['slaughter'], ...same]).safer).toEqual(['vegetarian']);
    // So does one that only starts the same.
    expect(against([...same, ['egg', 'slaughter']])).toEqual(against([['egg', 'slaughter']]));
    expect(against([['egg', 'slaughter']])).not.toEqual(against([['egg']]));
  });

  it('tries each combination of the settings involved', () => {
    // Safer when setting A is on and B is off; stricter when B is on.
    const diet: DietExclusions = {
      id: 'test',
      excluded: [],
      settings: [{ categories: ['a'] }, { categories: ['b'] }, { categories: ['unrelated'] }],
    };
    expect(claimDirection({ mayComeFrom: ['a', 'c'] }, { comesFrom: ['b'] }, [diet])).toEqual({
      safer: ['test'],
      stricter: ['test'],
    });
    expect(claimDirection({ mayComeFrom: ['a', 'c'] }, { comesFrom: ['c'] }, [diet])).toEqual({
      safer: ['test'],
      stricter: [],
    });
  });

  it('counts a claim as both when too many settings are involved to try', () => {
    const categories = Array.from({ length: 17 }, (_, i) => `c${i}`);
    const diet: DietExclusions = {
      id: 'test',
      excluded: [],
      settings: categories.map((c) => ({ categories: [c] })),
    };
    const d = claimDirection({ mayComeFrom: categories }, { comesFrom: ['c0'] }, [diet]);
    expect(d).toEqual({ safer: ['test'], stricter: ['test'] });
    expect(needsEvidence(d)).toBe(true);
  });
});
