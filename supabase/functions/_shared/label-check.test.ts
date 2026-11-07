import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bracketsBalance, checkRead, compareWithOcr } from './label-check.ts';

// The owner's checked lists (step 0.4) and Claude's saved reads of the same photos (steps 2.1 and
// 2.2). The checked list stands in for the phone's OCR text, which this test set doesn't have.
const labels = (
  JSON.parse(readFileSync('data/label-test/labels.json', 'utf8')) as {
    labels: { id: string; product: string; text: string }[];
  }
).labels;
const reads = (
  JSON.parse(readFileSync('data/label-test/results/reads.json', 'utf8')) as {
    reads: {
      label: string;
      model: string;
      run: number;
      prompt: string;
      read: { found: boolean; text: string; unreadable: string[] } | null;
    }[];
  }
).reads;

const checked = (id: string) => labels.find((l) => l.id === id)!.text;
const savedRead = (prompt: string, model: string, label: string, run: number) =>
  reads.find(
    (r) => r.prompt.startsWith(prompt) && r.model === model && r.label === label && r.run === run,
  )!.read!;
const clean = (text: string) => ({ found: true, text, unreadable: [] });
/** The checked list as the phone might read the whole package: name above, nutrition panel and address around it. */
const onPackage = (id: string, text = checked(id)) => {
  const product = labels.find((l) => l.id === id)!.product;
  return `${product.toUpperCase()} ORGANIC Nutrition Facts Serving size 1 cup Calories 200 Total Fat 2g ${text} Distributed by Example Foods Inc., Anytown, USA. Product of USA. Organic`;
};

describe('a read that matches the label', () => {
  it.each(labels.map((l) => l.id))('%s passes, with the rest of the package around it', (id) => {
    expect(checkRead(clean(checked(id)), onPackage(id))).toEqual({
      doubts: [],
      ocr: { usable: true, missing: [], extra: [] },
    });
  });

  it('every saved read whose text is the checked list passes', () => {
    const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
    const exact = reads.filter((r) => r.read && norm(r.read.text) === norm(checked(r.label)));
    expect(exact.length).toBeGreaterThan(40);
    for (const r of exact) {
      expect(compareWithOcr(r.read!.text, checked(r.label)), `${r.label} run ${r.run}`).toEqual({
        usable: true,
        missing: [],
        extra: [],
      });
    }
  });

  it('allows for the small misreads OCR makes', () => {
    const ocr = onPackage(
      '04-protein-bar',
      checked('04-protein-bar')
        .replace('POLYDEXTROSE', 'P0LYDEXTROSE')
        .replace('GLYCERIN', 'GLYCERlN')
        .replace('SUNFLOWER LECITHIN', 'SUN-\nFLOWER LECITHIN')
        .replace('NATURAL FLAVOR', 'NATURALFLAVOR'),
    );
    expect(checkRead(clean(checked('04-protein-bar')), ocr).doubts).toEqual([]);
  });

  it("doesn't stretch to a word repeated elsewhere on the package", () => {
    const text = 'Organic durum wheat semolina.';
    const ocr =
      'ORGANIC PENNE RIGATE 16 OZ Nutrition Facts Calories 200 Ingredients: Organic durum wheat semolina. Organic';
    expect(compareWithOcr(text, ocr)).toEqual({ usable: true, missing: [], extra: [] });
  });
});

describe("what the comparison catches that Claude didn't flag", () => {
  it('an ingredient left out (Haiku, prompt 1, protein powder, run 3)', () => {
    const read = savedRead('1', 'claude-haiku-5-5', '07-protein-powder', 3);
    expect(read.unreadable).toEqual([]);
    const check = checkRead(read, onPackage('07-protein-powder'));
    expect(check.doubts).toEqual(['ocr_mismatch']);
    expect(check.ocr!.missing.join(' ')).toContain('millet');
  });

  it('an ingredient read twice (Haiku, prompt 2, protein bar, run 1)', () => {
    const read = savedRead('2', 'claude-haiku-5-5', '04-protein-bar', 1);
    expect(read.unreadable).toEqual([]);
    const check = checkRead(read, onPackage('04-protein-bar'));
    expect(check.doubts).toEqual(['ocr_mismatch']);
    expect(check.ocr!.extra).toEqual(['soy protein']);
  });

  it('ingredients in a different order', () => {
    const check = compareWithOcr(
      'Ingredients: sugar, salt, palm oil.',
      'Ingredients: sugar, palm oil, salt.',
    );
    expect(check.missing.length + check.extra.length).toBeGreaterThan(0);
  });

  it('an ingredient that is not on the label', () => {
    expect(
      compareWithOcr('Ingredients: wheat flour, gelatin, salt.', 'INGREDIENTS: WHEAT FLOUR, SALT.'),
    ).toEqual({
      usable: true,
      missing: [],
      extra: ['gelatin'],
    });
  });
});

describe("when the phone's text can't be compared", () => {
  it('there is no OCR text', () => {
    expect(checkRead(clean('Ingredients: salt.'), undefined)).toEqual({ doubts: [], ocr: null });
    expect(checkRead(clean('Ingredients: salt.'), '  ')).toEqual({ doubts: [], ocr: null });
  });

  it('too little of the read is in it, so it says nothing', () => {
    expect(compareWithOcr(checked('08-enchilada-sauce'), 'NET WT 10 OZ  sauce  BEST BY')).toEqual({
      usable: false,
      missing: [],
      extra: [],
    });
    expect(checkRead(clean(checked('08-enchilada-sauce')), 'NET WT 10 OZ').doubts).toEqual([]);
  });

  it('a read that stops early is not caught: the OCR text after it looks like the rest of the package', () => {
    const full = checked('05-dried-strawberries');
    const cut = full.slice(0, full.indexOf(',') + 1);
    expect(compareWithOcr(cut, full).missing).toEqual([]);
  });
});

describe('other doubts', () => {
  it('a failed read', () => {
    expect(checkRead(null, 'anything').doubts).toEqual(['failed']);
  });

  it('no ingredient list in the photo', () => {
    expect(checkRead({ found: false, text: '', unreadable: [] }, 'anything').doubts).toEqual([
      'no_list',
    ]);
  });

  it('part of the list unreadable', () => {
    const read = savedRead('2', 'claude-sonnet-5-5', '09-herb-crackers', 1);
    expect(checkRead(read, null).doubts).toEqual(['unreadable']);
  });

  it('brackets that don’t balance', () => {
    expect(checkRead(clean('Ingredients: flour (wheat, salt.'), null).doubts).toEqual([
      'unbalanced',
    ]);
  });
});

describe('bracketsBalance', () => {
  it.each(labels.map((l) => l.id))('%s balances', (id) => {
    expect(bracketsBalance(checked(id))).toBe(true);
  });

  it('counts round, square and curly brackets as one kind, in order', () => {
    expect(bracketsBalance('a (b [c] {d})')).toBe(true);
    expect(bracketsBalance('a (b')).toBe(false);
    expect(bracketsBalance('a) (b')).toBe(false);
  });
});
