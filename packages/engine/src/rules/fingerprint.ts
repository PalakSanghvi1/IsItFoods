/**
 * A short fingerprint of a label's ingredient text, so a rule can tell when the label it was
 * checked against has changed. Case, accents, spacing, bracket style and most punctuation don't
 * count; any change to the words, their order, or how they're grouped does.
 */
export function labelFingerprint(text: string): string {
  const normal = text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[[{]/g, '(')
    .replace(/[\]}]/g, ')')
    .replace(/[^a-z0-9(),;%]+/g, ' ')
    .replace(/\s*([(),;])\s*/g, '$1')
    .trim()
    .replace(/^ingredients?\s+/, '');
  return fnv1a(normal, 0x811c9dc5) + fnv1a(normal, 0x01000193);
}

/** 32-bit FNV-1a as 8 hex digits. Two of these with different seeds make the fingerprint. */
function fnv1a(text: string, seed: number): string {
  let hash = seed >>> 0;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}
