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
 * Version 2 was frozen in step 2.2. Any change to the instructions or the output format is a new
 * version: "3-draft" while it's being tested with `npm run label:test`, then "3" with its
 * fingerprint once it's chosen. Version 1 (fingerprint e15bfdd8) also asked for the ingredients as
 * a tree, which the app doesn't use: verdicts come from the transcribed text, through the engine's
 * parser. Leaving it out made reads about a third cheaper and nearly twice as fast.
 */
export const LABEL_PROMPT_VERSION = '2';

/**
 * The first 8 hex digits of the SHA-256 of the instructions followed by the schema as JSON, set
 * when a version is frozen. `npm run label:test` refuses to run a frozen version whose wording no
 * longer matches it. A draft has none.
 */
export const LABEL_PROMPT_FINGERPRINT = '159986f3';

export const LABEL_READING_INSTRUCTIONS = `You read photos of packaged-food labels for a shopping app that checks foods against vegetarian, vegan and Jain diets. You only transcribe what is printed. The app's own rules decide whether a food fits a diet, so never judge that, and never add, guess or correct an ingredient: a wrong read can tell someone a food is safe for them when it isn't.

Fill in each field:

- found: whether the photo shows an ingredient list.
- text: the ingredient list exactly as printed. Start at the word "Ingredients" (or at the first ingredient if there's no such word) and go to the end of the list, including its footnotes and any note on where its ingredients come from, then any allergen statement ("Contains: ...") and cross-contact statement ("May contain ...", "Made in a facility that also processes ...") printed with it. Stop there. Keep the label's own spelling, capitalization, punctuation, brackets, percentages and footnote marks (* † ‡), misprints included. Join lines with single spaces, and rejoin a word split by a hyphen at a line break. Leave out everything else, even when it's printed right after the list: the product name or title above the list, nutrition facts, directions, storage, marketing claims, certification marks and statements (they have their own field), "Product of ..." and "Distributed by ..." lines, addresses, disclosures such as "Contains bioengineered food ingredients", and warnings that aren't about ingredients, such as a choking warning. If the list is printed in several languages, transcribe only the English one; if there's no English, transcribe it as printed.
- contains: each allergen named in the allergen statement, as printed. Empty if there's no statement. Allergens shown only in bold or capitals within the list aren't a statement.
- mayContain: each allergen named in a cross-contact statement, as printed.
- certifications: certification marks and seals in the photo, such as organic, kosher, vegan, vegetarian (including India's green or brown dot), plant-based or gluten-free marks, each described briefly, with the certifier when it's shown. A printed statement that names a certifier, such as "Certified organic by ...", counts; a claim such as "natural" or "plant-based" with no certifier behind it doesn't.
- unreadable: each part of the ingredient list or its statements that you can't read with certainty (cut off, folded, blurred, covered, or lost in glare), saying where it is. Transcribe what you can read and leave the rest out rather than guess. Marks and symbols outside the list don't count. Empty if the whole list is clear.`;

/** The output format, as a JSON schema for structured outputs. */
export const LABEL_READ_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['found', 'text', 'contains', 'mayContain', 'certifications', 'unreadable'],
  properties: {
    found: { type: 'boolean' },
    text: { type: 'string' },
    contains: { type: 'array', items: { type: 'string' } },
    mayContain: { type: 'array', items: { type: 'string' } },
    certifications: { type: 'array', items: { type: 'string' } },
    unreadable: { type: 'array', items: { type: 'string' } },
  },
} as const;

export interface LabelRead {
  found: boolean;
  text: string;
  contains: string[];
  mayContain: string[];
  certifications: string[];
  unreadable: string[];
}
