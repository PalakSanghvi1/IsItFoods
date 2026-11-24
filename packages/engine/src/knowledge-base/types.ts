/** Where an ingredient can come from, e.g. `slaughter`, `dairy`, `anantkay` (docs/diet-definitions.md). */
export interface Category {
  id: string;
  label: string;
  /**
   * In a shopper's words, as an answer to "Where does this ingredient come from?" (sourceAnswers).
   * Optional, like the two below, so the app still reads releases published before it.
   */
  asSource?: string;
  /**
   * What it takes out of a broader answer offered beside it, by that answer's category: roots aren't
   * the category `plant`, so beside them "Plants" reads "Plants, but not roots, bulbs or sprouts".
   */
  notIn?: Partial<Record<string, string[]>>;
  /** The same for how something is made: "With no alcohol". */
  without?: Partial<Record<string, string[]>>;
  /** Whether a mixture that could hold many things can be only this, like "Only plants". */
  wholeMixture?: boolean;
  /**
   * That a mixture has it, whatever else is in it: "It has meat, fish, bones or animal fat in it".
   * Only for what every diet always excludes, since a claim still names one category.
   */
  asContained?: string;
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
  /**
   * A mix whose parts can each come from anywhere, like natural flavors or spices. A qualifier never
   * narrows it: "soy" in "natural flavor (soy)" is an allergen note, not the only source.
   */
  mixture?: boolean;
  /**
   * A food made from other ingredients, like cheese or seasoning. When the label lists all its
   * sub-ingredients, they settle where it may come from. What it always contains still counts.
   */
  composite?: boolean;
  /**
   * Its own answers to "Where does this ingredient come from?", by category, where the category's
   * words would read wrong or say too little: "Made with microbial rennet" for cheese.
   */
  sourceAnswers?: Partial<Record<string, string>>;
}

/** Words on a label that settle where an ingredient comes from, like "soy" in "soy lecithin". */
export interface Qualifier {
  id: string;
  label: string;
  /** Spellings as they appear on labels. */
  words: string[];
  /** The ingredient can only come from these categories. */
  onlyFrom?: string[];
  /** The ingredient can't come from these categories. */
  notFrom?: string[];
  /** The ingredients it applies to. Without it, it applies to every ingredient that isn't a mixture. */
  appliesTo?: string[];
}

export interface KnowledgeBase {
  categories: Category[];
  diets: Diet[];
  groups: IngredientGroup[];
  ingredients: Ingredient[];
  qualifiers: Qualifier[];
  /** Words that describe form or processing without changing the source, like "natural" or "nonfat". */
  descriptors: string[];
}
