import { describe, expect, it } from 'vitest';
import { worstVerdict } from './verdict';

describe('worstVerdict', () => {
  it('is yes only when every ingredient is yes', () => {
    expect(worstVerdict(['yes', 'yes'])).toBe('yes');
  });

  it("lets can't confirm beat yes", () => {
    expect(worstVerdict(['yes', 'cant_confirm', 'yes'])).toBe('cant_confirm');
  });

  it("lets incomplete beat can't confirm", () => {
    expect(worstVerdict(['cant_confirm', 'incomplete', 'yes'])).toBe('incomplete');
  });

  it('lets no beat everything', () => {
    expect(worstVerdict(['yes', 'incomplete', 'no', 'cant_confirm'])).toBe('no');
  });

  it('treats an empty list as incomplete', () => {
    expect(worstVerdict([])).toBe('incomplete');
  });
});
