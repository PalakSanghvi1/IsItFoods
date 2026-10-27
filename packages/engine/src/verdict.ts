/**
 * Verdicts from best to worst. A product's verdict is its worst ingredient's verdict
 * (docs/diet-definitions.md, "How a verdict is decided").
 */
export const VERDICTS = ['yes', 'cant_confirm', 'incomplete', 'no'] as const;

export type Verdict = (typeof VERDICTS)[number];

/** The worst verdict in the list. With no ingredients there's nothing to judge, so it's incomplete. */
export function worstVerdict(verdicts: readonly Verdict[]): Verdict {
  if (verdicts.length === 0) return 'incomplete';
  return verdicts.reduce((worst, v) => (VERDICTS.indexOf(v) > VERDICTS.indexOf(worst) ? v : worst));
}
