import { VERDICTS } from '@isitfoods/engine';
import { describe, expect, it } from 'vitest';

import { colors, verdictLabels, verdictTones, verifiedTone } from './tokens';

/** WCAG 2 contrast ratio between two #RRGGBB colors. */
function contrast(a: string, b: string): number {
  const [la, lb] = [luminance(a), luminance(b)];
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

describe('design tokens', () => {
  it('give every verdict a tone and a label', () => {
    for (const verdict of VERDICTS) {
      expect(verdictTones[verdict]).toBeDefined();
      expect(verdictLabels[verdict]).toBeTruthy();
    }
  });

  // WCAG AA asks for 4.5:1 for small text, which chips and captions are.
  it.each([
    ...VERDICTS.map((v) => [`${v} chip`, verdictTones[v].text, verdictTones[v].background]),
    ['verified chip', verifiedTone.text, verifiedTone.background],
    ['text', colors.text, colors.background],
    ['body text', colors.textBody, colors.surface],
    ['muted text on the screen', colors.textMuted, colors.background],
    ['muted text in a card', colors.textMuted, colors.surface],
    ['muted text on a segmented control', colors.textMuted, colors.sunken],
    ['links', colors.accent, colors.background],
    ['primary buttons', colors.onAccent, colors.accent],
    ['the "On" chip', colors.accentPressed, colors.accentSoft],
  ])('keep %s readable', (_, text, background) => {
    expect(contrast(text!, background!)).toBeGreaterThanOrEqual(4.5);
  });
});
