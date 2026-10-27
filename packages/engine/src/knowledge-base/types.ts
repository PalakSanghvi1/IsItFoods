/** Where an ingredient can come from, e.g. `slaughter`, `dairy`, `anantkay` (docs/diet-definitions.md). */
export interface Category {
  id: string;
  label: string;
}

export interface DietSetting {
  id: string;
  /** Phrased as "Avoid ..."; when the setting is on, its categories are excluded. */
  label: string;
  categories: string[];
  /** Whether the setting is on in each of the diet's presets. */
  defaults: Record<string, boolean>;
}

export interface Diet {
  id: string;
  label: string;
  /** Preset ids, e.g. `default`, or `standard` and `strict` for Jain. */
  presets: string[];
  /** Categories this diet always excludes, whatever the settings. */
  excluded: string[];
  settings: DietSetting[];
}

export interface IngredientGroup {
  id: string;
  label: string;
}

export interface Ingredient {
  id: string;
  name: string;
  group: string;
  /** Spellings as they appear on labels, including E-numbers. */
  aliases: string[];
  /** Categories the ingredient definitely involves. */
  alwaysContains?: string[];
  /** Possible origins, at least one of which applies; the label doesn't say which. */
  mayComeFrom?: string[];
  typicalSourceUs?: string;
  /** How often the problem version shows up in US products. */
  concern?: string;
  howToResolve?: string;
  commonIn?: string;
  notes?: string;
}

export interface KnowledgeBase {
  categories: Category[];
  diets: Diet[];
  groups: IngredientGroup[];
  ingredients: Ingredient[];
}
