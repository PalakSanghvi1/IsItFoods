/**
 * The "check the package if unsure" note (build plan step 4.8). Its wording, and where it shows,
 * are the owner's decisions (2026-11-22): the first-run screen, the ingredient screen, and under
 * the verdicts on the result and label screens. It doesn't mention allergies. Plain TypeScript, so
 * the tests run it in Node.
 */

export const CHECK_PACKAGE_NOTE =
  'Verdicts come from the ingredient list and our rules. Recipes change and lists can be wrong, so if you’re unsure, check the package.';

/** What the label screen says under its verdicts: where its list came from, then the note. */
export function labelScreenNote(from: 'photo' | 'typed'): string {
  return from === 'photo'
    ? `The list was read from your photo. ${CHECK_PACKAGE_NOTE}`
    : `Typed lists aren’t saved. ${CHECK_PACKAGE_NOTE}`;
}
