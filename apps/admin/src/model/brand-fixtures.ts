/** Made-up products and rules of a made-up brand, for the brand rules' tests. */
import { labelFingerprint } from '@isitfoods/engine';
import type { BrandRuleRow, ProductFacts, RuleRow } from '../api/types.ts';

export const CHEESE = 'Pasteurized milk, cheese cultures, salt, enzymes.';
export const CRACKERS = 'Wheat flour, cheese (milk, cultures, salt, enzymes), salt.';
export const SALSA = 'Tomatoes, onions, salt.';

export function product(
  barcode: string,
  name: string,
  { text = CHEESE, ...facts }: Partial<ProductFacts> & { text?: string | null } = {},
): ProductFacts {
  return {
    barcode,
    found: true,
    market: 'US',
    name,
    brand_name: '[Brand]',
    brand_owner: '[Maker] Inc',
    off: null,
    product: {
      name,
      brand: '[Brand]',
      size: '8 oz',
      brand_id: null,
      product_line_id: null,
      manufacturer_id: null,
    },
    ingredients:
      text === null
        ? null
        : { text, source: 'usda', source_date: '2026-04-01', fingerprint: labelFingerprint(text) },
    ...facts,
  };
}

export const ruleRow = (
  id: string,
  barcode: string,
  { text = CHEESE, now = text, ...row }: Partial<RuleRow> & { text?: string; now?: string } = {},
): RuleRow => ({
  id,
  scope: 'product',
  scope_id: barcode,
  market: 'US',
  product: { name: 'Cheese', brand: '[Brand]' },
  ingredient_id: 'enzymes',
  within_ingredient_id: null,
  comes_from: ['fermentation_additive'],
  evidence_kind: 'manufacturer_statement',
  evidence_date: '2026-12-01',
  status: 'active',
  verified_at: '2026-12-02T00:00:00Z',
  created_at: '',
  updated_at: '',
  submission_id: null,
  brand_rule_id: null,
  added_by: null,
  labels: [
    {
      barcode,
      fingerprint: labelFingerprint(text),
      checked_at: '2026-12-02T00:00:00Z',
      current_fingerprint: labelFingerprint(now),
    },
  ],
  evidence: null,
  ...row,
});

export const BRAND: BrandRuleRow = {
  id: 'brand-1',
  name: '[Brand]',
  brand_texts: ['[brand]'],
  brand_owners: ['[maker] inc'],
  market: 'US',
  ingredient_id: 'enzymes',
  within_ingredient_id: null,
  comes_from: ['fermentation_additive'],
  status: 'active',
  approved_at: '2026-12-02T00:00:00Z',
  created_at: '2026-12-02T00:00:00Z',
  updated_at: '2026-12-02T00:00:00Z',
  evidence: {
    id: 'evidence-1',
    kind: 'manufacturer_statement',
    date: '2026-12-01',
    file_path: null,
    link: null,
    note: 'Their consumer team: the enzymes in every cheese are microbial.',
  },
  exceptions: [],
};
