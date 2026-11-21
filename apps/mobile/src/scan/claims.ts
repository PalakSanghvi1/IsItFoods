/**
 * Claims printed on a package that usually mean a different recipe from a look-alike, such as
 * "gluten free". They come from Open Food Facts' labels (the product_claims table). Diet claims
 * such as "vegan" are never among them, so a package's claim can't sit next to a different verdict
 * from the rules. Plain TypeScript with no React Native imports, so the tests run it in Node.
 */

export type Claim = 'gluten_free' | 'organic' | 'no_added_sugar' | 'sugar_free' | 'lactose_free';

/** How each claim reads, and how a name that already says it reads. */
const CLAIMS: Record<Claim, { label: string; inName: RegExp }> = {
  gluten_free: { label: 'Gluten free', inName: /\bgluten[\s-]*free\b/i },
  organic: { label: 'Organic', inName: /\borganic\b/i },
  no_added_sugar: { label: 'No added sugar', inName: /\bno\s+(added\s+)?sugars?\b/i },
  sugar_free: { label: 'Sugar free', inName: /\b(sugar[\s-]*free|zero\s+sugar|no\s+sugars?)\b/i },
  lactose_free: { label: 'Lactose free', inName: /\blactose[\s-]*free\b/i },
};

/** The claims in a database answer or a saved scan, leaving out any it doesn't know. */
export function readClaims(value: unknown): Claim[] {
  if (!Array.isArray(value)) return [];
  return value.filter((c): c is Claim => typeof c === 'string' && Object.hasOwn(CLAIMS, c));
}

/** The claims to show beside a product's name: those the name doesn't already say. */
export function claimLabels(claims: readonly Claim[], name: string): string[] {
  return claims.filter((c) => !CLAIMS[c].inName.test(name)).map((c) => CLAIMS[c].label);
}
