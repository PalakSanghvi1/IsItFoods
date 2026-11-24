import categoriesFile from '../../data/categories.json' with { type: 'json' };
import dietsFile from '../../data/diets.json' with { type: 'json' };
import ingredientsFile from '../../data/ingredients.json' with { type: 'json' };
import qualifiersFile from '../../data/qualifiers.json' with { type: 'json' };
import type { KnowledgeBase } from './types.ts';

/** Format version of the files in packages/engine/data. Bump it on breaking structure changes. */
export const KNOWLEDGE_BASE_SCHEMA_VERSION = 1;

export const knowledgeBaseFileVersions = {
  categories: categoriesFile.schemaVersion,
  diets: dietsFile.schemaVersion,
  ingredients: ingredientsFile.schemaVersion,
  qualifiers: qualifiersFile.schemaVersion,
};

/** The bundled ingredient database: categories, diets with their settings, ingredients, and qualifiers. */
export const knowledgeBase: KnowledgeBase = {
  categories: categoriesFile.categories,
  diets: dietsFile.diets,
  groups: ingredientsFile.groups,
  ingredients: ingredientsFile.ingredients,
  qualifiers: qualifiersFile.qualifiers,
  descriptors: qualifiersFile.descriptors,
};

export { validateKnowledgeBase } from './validate.ts';
export type * from './types.ts';
