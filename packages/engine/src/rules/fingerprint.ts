// The read-label Edge Function imports this file under Deno, so it imports nothing: Deno needs
// import paths to end in .ts, and the app's type check refuses them.

/** The fingerprint's version, at its start, so fingerprints from different versions never match. */
export const LABEL_FINGERPRINT_VERSION = 'v2';

/**
 * A short fingerprint of a label's ingredient text, so a rule can tell when the label it was
 * checked against has changed. Only spacing doesn't count: the text is tidied as the parser tidies
 * it, so it changes whenever what the parser reads could (barring a hash collision: two 32-bit
 * FNV-1a, compact, not cryptographic). Case, punctuation, footnote marks, accents and the
 * "Ingredients:" heading all count, because the parser reads some of them: "Salt. *Gelatin" makes
 * the gelatin a footnote, and "CONTAINS MILK" in capitals starts an allergen statement.
 *
 * Version 1 (16 hex digits, no prefix) ignored case and most punctuation. It's kept only in
 * `scripts/fingerprint-v1.ts`, to find the list a rule was checked against.
 */
export function labelFingerprint(text: string): string {
  return `${LABEL_FINGERPRINT_VERSION}:${contentHash(tidySpacing(text))}`;
}

/**
 * A compact hash of any text, as 16 hex digits: the two 32-bit FNV-1a a label's fingerprint is made
 * of, without its version or tidying. Not cryptographic: for telling apart what someone was looking
 * at from what's there now, as a brand rule's products are (`memberKey`).
 */
export function contentHash(text: string): string {
  return `${fnv1a(text, 0x811c9dc5)}${fnv1a(text, 0x01000193)}`;
}

/**
 * A label's text with every run of spacing (spaces, tabs, line breaks, no-break spaces) made one
 * space, and none at either end. The parser starts from this, so two texts that tidy the same
 * parse the same, and the fingerprint hashes it. `label_text_key` in the database tidies the same
 * way.
 */
export function tidySpacing(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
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
