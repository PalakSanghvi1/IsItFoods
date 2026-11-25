import { describe, expect, it } from 'vitest';
import { knowledgeBase } from '../knowledge-base';
import type { KnowledgeBase } from '../knowledge-base/types';
import { rulesForProduct, type SourceRule } from '../rules/rules';
import { buildRelease, readRelease, RELEASE_FORMAT } from './release';

const rule = (id: string, overrides: Partial<SourceRule> = {}): SourceRule => ({
  id,
  scope: 'product',
  scopeId: '00012345678905',
  market: 'US',
  ingredient: 'enzymes',
  comesFrom: ['plant'],
  verifiedLabels: [{ product: '00012345678905', fingerprint: 'abc' }],
  evidence: { kind: 'manufacturer_statement', date: '2026-10-01' },
  ...overrides,
});

/** The same JSON with every object's keys in reverse order, as the database might store it. */
function reordered(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reordered);
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .reverse()
        .map(([k, v]) => [k, reordered(v)]),
    );
  }
  return value;
}

const clone = (kb: KnowledgeBase): KnowledgeBase => JSON.parse(JSON.stringify(kb)) as KnowledgeBase;

describe('buildRelease', () => {
  it('packages the bundled knowledge base, in this format, and reads back', () => {
    const release = buildRelease(knowledgeBase, []);
    expect(release.format).toBe(RELEASE_FORMAT);
    expect(release.version).toMatch(/^[0-9a-f]{16}$/);
    expect(readRelease(JSON.parse(JSON.stringify(release)))).toEqual({ release, problems: [] });
  });

  it('gives the same version for the same content, whatever the key order or rule order', () => {
    const a = buildRelease(knowledgeBase, [
      rule('r1'),
      rule('r2', {
        scopeId: '00012345678912',
        verifiedLabels: [{ product: '00012345678912', fingerprint: 'x' }],
      }),
    ]);
    const b = buildRelease(clone(knowledgeBase), [...a.rules].reverse());
    expect(b.version).toBe(a.version);
    expect(b.rules.map((r) => r.id)).toEqual(['r1', 'r2']);
    const fromDatabase = readRelease(reordered(JSON.parse(JSON.stringify(a))));
    expect(fromDatabase.problems).toEqual([]);
    expect(fromDatabase.release?.version).toBe(a.version);
  });

  it('puts a rule’s labels in order, and reads an older release as it was stored', () => {
    const labels = [
      { product: '00012345678912', fingerprint: 'x' },
      { product: '00012345678905', fingerprint: 'abc' },
    ];
    const brand = (verifiedLabels: SourceRule['verifiedLabels']) =>
      rule('r1', { scope: 'brand', scopeId: 'brand-1', verifiedLabels });
    const a = buildRelease(knowledgeBase, [brand(labels)]);
    const b = buildRelease(knowledgeBase, [brand([...labels].reverse())]);
    expect(a).toEqual(b);
    expect(a.rules[0]!.verifiedLabels.map((l) => l.product)).toEqual([
      '00012345678905',
      '00012345678912',
    ]);
    // Its version is of the content as stored, so labels out of order are another release's.
    expect(readRelease({ ...a, rules: [brand(labels)] }).problems).toEqual([
      "the content doesn't match its version",
    ]);
    expect(readRelease(a).problems).toEqual([]);
  });

  it('changes the version when a spelling, a descriptor or a rule changes', () => {
    const base = buildRelease(knowledgeBase, []).version;
    const spelling = clone(knowledgeBase);
    spelling.ingredients[0]!.aliases.push('a new spelling');
    const descriptor = clone(knowledgeBase);
    descriptor.descriptors.push('heirloom');
    const versions = [
      buildRelease(spelling, []).version,
      buildRelease(descriptor, []).version,
      buildRelease(knowledgeBase, [rule('r1')]).version,
    ];
    expect(new Set([base, ...versions]).size).toBe(4);
  });
});

describe('readRelease', () => {
  const good = () =>
    JSON.parse(JSON.stringify(buildRelease(knowledgeBase, [rule('r1')]))) as Record<
      string,
      unknown
    >;

  it('gives the app what the engine needs: the knowledge base and the rules that cover a product', () => {
    const { release } = readRelease(good());
    expect(release!.knowledgeBase.ingredients).toHaveLength(knowledgeBase.ingredients.length);
    expect(
      rulesForProduct(release!.rules, { barcode: '00012345678905' }, 'abc').rules,
    ).toHaveLength(1);
  });

  it('refuses a format this engine doesn’t read', () => {
    expect(readRelease({ ...good(), format: RELEASE_FORMAT + 1 }).problems).toEqual([
      `format ${RELEASE_FORMAT + 1} isn't one this app reads (${RELEASE_FORMAT})`,
    ]);
  });

  it('refuses content that doesn’t match its version', () => {
    const changed = good();
    (changed.knowledgeBase as KnowledgeBase).descriptors.push('heirloom');
    expect(readRelease(changed).problems).toEqual(["the content doesn't match its version"]);
  });

  it('refuses rules the validator rejects, even with a matching version', () => {
    const bad = JSON.parse(
      JSON.stringify(buildRelease(knowledgeBase, [rule('r1', { ingredient: 'unicorn' })])),
    );
    expect(readRelease(bad).problems).toEqual(['rule r1: unknown ingredient "unicorn"']);
  });

  it('refuses something that isn’t a release', () => {
    expect(readRelease(null).problems).toEqual(['not a release']);
    expect(readRelease({ format: RELEASE_FORMAT, version: 'x', rules: [] }).problems).toEqual([
      'the knowledge base has no categories, diets, groups, ingredients, qualifiers, descriptors',
    ]);
    expect(readRelease({ ...good(), rules: 'none' }).problems).toEqual(['no rules list']);
  });

  it('refuses a damaged release instead of throwing', () => {
    const damaged = { ...good(), rules: [{ id: 'r1' }] };
    const { release, problems } = readRelease(damaged);
    expect(release).toBeNull();
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^the release is malformed: /);
  });
});
