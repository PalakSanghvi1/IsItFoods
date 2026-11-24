// Version 1 of labelFingerprint, frozen as it was until build plan step 4.8f, so
// scripts/refingerprint.ts can find the list a rule was checked against. Nothing else may use it:
// it ignores case and most punctuation, which the parser reads.

/** Version 1 of the label fingerprint: 16 hex digits, no version prefix. */
export function labelFingerprintV1(text: string): string {
  const normal = text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[[{]/g, '(')
    .replace(/[\]}]/g, ')')
    .replace(/[^a-z0-9(),;%]+/g, ' ')
    .replace(/\s*([(),;])\s*/g, '$1')
    .trim()
    .replace(/^ingredients?\s+/, '');
  return fnv1a(normal, 0x811c9dc5) + fnv1a(normal, 0x01000193);
}

function fnv1a(text: string, seed: number): string {
  let hash = seed >>> 0;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}
