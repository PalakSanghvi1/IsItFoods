import { describe, expect, it } from 'vitest';

import { CHECK_PACKAGE_NOTE, labelScreenNote } from './check-package';

describe('the check-the-package note', () => {
  // The owner chose this wording on 2026-11-22. Changing it is their decision: update this test in
  // the same PR.
  it('keeps the decided wording, without an allergy line', () => {
    expect(CHECK_PACKAGE_NOTE).toBe(
      'Verdicts come from the ingredient list and our rules. Recipes change and lists can be wrong, so if you’re unsure, check the package.',
    );
    expect(CHECK_PACKAGE_NOTE).not.toMatch(/allerg/i);
  });

  it('says on the label screen where the list came from first', () => {
    expect(labelScreenNote('photo')).toBe(
      `The list was read from your photo. ${CHECK_PACKAGE_NOTE}`,
    );
    expect(labelScreenNote('typed')).toBe(`Typed lists aren’t saved. ${CHECK_PACKAGE_NOTE}`);
  });
});
