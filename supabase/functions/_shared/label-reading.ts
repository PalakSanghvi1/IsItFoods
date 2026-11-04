/**
 * How Claude reads a label photo: the instructions and the fixed output format. The label-reading
 * test (scripts/label-reading-test.ts, build plan step 2.1) uses them now, and the label-reading
 * Edge Function (step 3.6) will use the same file, so the prompt that was tested is the one that
 * ships.
 *
 * Claude only transcribes. The rules engine decides every verdict (docs/architecture.md, rule 1).
 * This file has no imports, so both Node and Deno can load it.
 */

/**
 * Version 1 was frozen in step 2.2. Any change to the instructions or the output format is a new
 * version: name it "2-draft" while it's being tested with `npm run label:test`, then "2" with its
 * fingerprint once it's chosen.
 */
export const LABEL_PROMPT_VERSION = '1';

/**
 * The first 8 hex digits of the SHA-256 of the instructions followed by the schema as JSON.
 * `npm run label:test` refuses to run a frozen version whose wording no longer matches it.
 */
export const LABEL_PROMPT_FINGERPRINT = 'e15bfdd8';

export const LABEL_READING_INSTRUCTIONS = `You read photos of packaged-food labels for a shopping app that checks foods against vegetarian, vegan and Jain diets. You only transcribe what is printed. The app's own rules decide whether a food fits a diet, so never judge that, and never add, guess or correct an ingredient: a wrong read can tell someone a food is safe for them when it isn't.

Fill in each field:

- found: whether the photo shows an ingredient list.
- text: the ingredient list exactly as printed. Start at the word "Ingredients" (or at the first ingredient if there's no such word) and go to the end of the list, including its footnotes and any note on where its ingredients come from, then any allergen statement ("Contains: ...") and cross-contact statement ("May contain ...", "Made in a facility that also processes ...") printed with it. Stop there. Keep the label's own spelling, capitalization, punctuation, brackets, percentages and footnote marks (* † ‡), misprints included. Join lines with single spaces, and rejoin a word split by a hyphen at a line break. Leave out everything else, even when it's printed right after the list: the product name or title above the list, nutrition facts, directions, storage, marketing claims, certification marks and statements (they have their own field), "Product of ..." and "Distributed by ..." lines, addresses, disclosures such as "Contains bioengineered food ingredients", and warnings that aren't about ingredients, such as a choking warning. If the list is printed in several languages, transcribe only the English one; if there's no English, transcribe it as printed.
- ingredients: the same list as a tree, in printed order. One entry per ingredient, with \`parent\` set to the index in this array of the entry it's listed under, or null at the top level. Everything inside an ingredient's brackets goes under it as entries of their own, including a source such as "(soy)" and additive numbers such as "(508 & 412)", and so do the items after a section header like "Filling:". Give each name as printed, without its bracketed part, footnote marks or percentages. Leave out headers that only say how much follows, like "Contains 2% or less of:", and list what follows at that header's level. Include an ingredient named in a sentence of its own, such as a processing aid. Leave out the allergen and cross-contact statements, which have their own fields.
- contains: each allergen named in the allergen statement, as printed. Empty if there's no statement. Allergens shown only in bold or capitals within the list aren't a statement.
- mayContain: each allergen named in a cross-contact statement, as printed.
- certifications: certification marks and seals in the photo, such as organic, kosher, vegan, vegetarian (including India's green or brown dot), plant-based or gluten-free marks, each described briefly, with the certifier when it's shown. A printed statement that names a certifier, such as "Certified organic by ...", counts; a claim such as "natural" or "plant-based" with no certifier behind it doesn't.
- unreadable: each part of the ingredient list or its statements that you can't read with certainty (cut off, folded, blurred, covered, or lost in glare), saying where it is. Transcribe what you can read and leave the rest out rather than guess. Marks and symbols outside the list don't count. Empty if the whole list is clear.`;

/** The output format, as a JSON schema for structured outputs (no recursion, so the tree is flat). */
export const LABEL_READ_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'found',
    'text',
    'ingredients',
    'contains',
    'mayContain',
    'certifications',
    'unreadable',
  ],
  properties: {
    found: { type: 'boolean' },
    text: { type: 'string' },
    ingredients: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'parent'],
        properties: {
          name: { type: 'string' },
          parent: { anyOf: [{ type: 'integer' }, { type: 'null' }] },
        },
      },
    },
    contains: { type: 'array', items: { type: 'string' } },
    mayContain: { type: 'array', items: { type: 'string' } },
    certifications: { type: 'array', items: { type: 'string' } },
    unreadable: { type: 'array', items: { type: 'string' } },
  },
} as const;

export interface LabelRead {
  found: boolean;
  text: string;
  ingredients: { name: string; parent: number | null }[];
  contains: string[];
  mayContain: string[];
  certifications: string[];
  unreadable: string[];
}
