/**
 * Runs the rules engine on the phone against a sample label, to show the engine package is wired
 * in (build plan step 4.1). The scan screen in step 4.3 replaces this.
 */
import {
  buildRelease,
  judgeLabel,
  knowledgeBase,
  matchLabel,
  parseLabel,
  type Verdict,
} from '@isitfoods/engine';

export const SAMPLE_LABEL =
  'Enriched wheat flour (wheat flour, niacin, reduced iron, thiamine mononitrate, riboflavin, ' +
  'folic acid), sugar, whey, onion powder, natural flavors, salt.';

export interface DietResult {
  /** The diet's label, with its preset when it has more than one, e.g. "Jain · Standard". */
  name: string;
  verdict: Verdict;
}

export interface EngineCheck {
  /** The bundled ingredient database's release version, as `npm run kb:publish` reports it. */
  version: string;
  ingredients: number;
  results: DietResult[];
}

/** Each diet's verdict for the label, at its default preset and settings. */
export function checkLabel(text: string = SAMPLE_LABEL): EngineCheck {
  const label = matchLabel(parseLabel(text));
  return {
    version: buildRelease(knowledgeBase, []).version,
    ingredients: knowledgeBase.ingredients.length,
    results: knowledgeBase.diets.map((diet) => {
      const { preset, verdict } = judgeLabel(label, { diet: diet.id });
      const name = diet.presets.length > 1 ? `${diet.label} · ${capitalize(preset)}` : diet.label;
      return { name, verdict };
    }),
  };
}

function capitalize(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}
