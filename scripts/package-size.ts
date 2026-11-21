// A package size as the package prints it, for telling look-alike products apart: USDA's
// packageWeight ("19 oz/538 g") and Open Food Facts' quantity ("12 oz (340 g)") are shortened to
// their first part, "19 oz" and "12 oz". Used by both imports.

/** The size's first part, in lower case, or null when there's no usable size. */
export function packageSize(raw: string | null | undefined): string | null {
  const first = (raw ?? '')
    .split(/[/(]/)[0]!
    .replace(/^\s*(net\s*(wt|weight)\.?|nt\.?\s*wt\.?)\s*:?/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  // A size has a number that isn't zero, and is short. Open Food Facts sometimes has the serving
  // size instead ("1 serving (14 g)").
  if (!/[1-9]/.test(first) || first.length > 24 || /serving/.test(first)) return null;
  return first;
}
