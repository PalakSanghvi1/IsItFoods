/**
 * Runs the rules engine on the phone against a sample label, with the shopper's own diet choices,
 * to show the engine package is wired in (build plan steps 4.1 and 4.2). The scan screen in step
 * 4.3 replaces this.
 */
import {
  buildRelease,
  judgeLabel,
  knowledgeBase,
  matchLabel,
  parseLabel,
  type Verdict,
} from '@isitfoods/engine';

import { dietChoices, dietName, type Preferences } from './diets/preferences';

export const SAMPLE_LABEL =
  'Enriched wheat flour (wheat flour, niacin, reduced iron, thiamine mononitrate, riboflavin, ' +
  'folic acid), sugar, whey, onion powder, natural flavors, salt.';

export interface DietResult {
  /** The diet as the app names it, e.g. "Jain · Standard". */
  name: string;
  verdict: Verdict;
}

export interface EngineCheck {
  /** The bundled ingredient database's release version, as `npm run kb:publish` reports it. */
  version: string;
  ingredients: number;
  results: DietResult[];
}

/** Each checked diet's verdict for the label, with the shopper's settings and overrides. */
export function checkLabel(prefs: Preferences, text: string = SAMPLE_LABEL): EngineCheck {
  const label = matchLabel(parseLabel(text));
  return {
    version: buildRelease(knowledgeBase, []).version,
    ingredients: knowledgeBase.ingredients.length,
    results: dietChoices(prefs, knowledgeBase).map((choice) => {
      const diet = knowledgeBase.diets.find((d) => d.id === choice.diet)!;
      return {
        name: dietName(diet, prefs.diets[diet.id]!),
        verdict: judgeLabel(label, choice).verdict,
      };
    }),
  };
}
