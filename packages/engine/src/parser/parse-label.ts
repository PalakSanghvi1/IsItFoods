/**
 * Turns a label's ingredient text into a tree, and pulls out the allergen and cross-contact
 * statements. It only finds structure: matching ingredients to the database is the matcher's job.
 *
 * Known limits:
 * - "and" never splits ingredients, so "mono- and diglycerides" stays whole. A joined phrase such
 *   as "citric acid and ascorbic acid" is left for the matcher to split.
 * - A period followed by a space ends a sentence, so an abbreviation like "vit. b12" splits.
 */

export interface ParsedIngredient {
  /** The ingredient as printed, with spacing tidied and footnote marks removed. */
  text: string;
  /** Sub-ingredients from parentheses or brackets, or the options in "X and/or Y". */
  children: ParsedIngredient[];
  /** True when the children are options ("one or more of", "and/or", "or"), not all present. */
  childrenAreAlternatives: boolean;
  /** True when the name itself lists the options, as in "lard and/or soybean oil". */
  optionsInName?: boolean;
  /**
   * True for a section header like "Filling:" or "Vitamins and Minerals:". The items after it, up
   * to the next header, are its children. It's kept, because it can name an ingredient too, such as
   * "Noodles:", or a missing comma can put one in it: "salt, kosher rennet crust: water".
   */
  section?: boolean;
  /** What it's for, when a parenthetical says so, e.g. "color" or "to preserve freshness". */
  purpose?: string;
}

/**
 * A problem with the list's brackets that the parser worked around. Its guess at where
 * sub-ingredients start and end could be wrong, and the list could be cut short, so a list with one
 * is never Yes.
 * - `unclosed_bracket`: `count` brackets never close, as in "salt (water".
 * - `extra_bracket`: a closing `bracket` with nothing to close, at `position` in the tidied text
 *   (counting from 1), as in "salt), sugar".
 * - `mismatched_bracket`: a bracket `closed` at `position` that doesn't match the one `opened`,
 *   as in "salt (sugar]". The parser reads it as closing that bracket.
 */
export type StructureProblem =
  | { kind: 'unclosed_bracket'; count: number }
  | { kind: 'extra_bracket'; bracket: string; position: number }
  | { kind: 'mismatched_bracket'; opened: string; closed: string; position: number };

export interface ParsedLabel {
  ingredients: ParsedIngredient[];
  /** The allergen statement: "Contains: Milk, Wheat" gives ["Milk", "Wheat"]. */
  contains: string[];
  /** Cross-contact warnings: "May contain ..." and "Made in a facility that also processes ...". */
  mayContain: string[];
  /** Footnotes (starting with *, † or ‡) and other statements that aren't ingredients. */
  notes: string[];
  /** Problems the parser worked around, such as unbalanced brackets, in words. */
  warnings: string[];
  /** Problems with the list's structure: it may be cut short or misread. */
  structureProblems: StructureProblem[];
}

const OPENERS = new Set(['(', '[', '{']);
const CLOSERS = new Set([')', ']', '}']);
const CLOSER_FOR: Record<string, string> = { '(': ')', '[': ']', '{': '}' };

const INGREDIENTS_HEADER = /^\s*ingredients?\s*[:\-–—]?\s*/i;
const FOOTNOTE = /^[*†‡]/;
const CONTAINS_NO = /^contains\s*:?\s*no\b/i;
// "Contains: Milk" and "Allergen Note: Contains Milk" are allergen statements; "Contains 2% or
// less of" and "contains one or more of" introduce more ingredients.
const ALLERGEN_LEAD =
  /^(?:allerg(?:en|y)\s+(?:notes?|information|info|advice|statement|declaration)\s*:\s*(?:contains\s*:?\s*)?|(?:contains|allergens?)\s*:?\s*)/i;
const CONTAINS_STATEMENT =
  /^(?:allerg(?:en|y)\s+(?:notes?|information|info|advice|statement|declaration)\s*:\s*(?:contains\s*:?\s*)?|(?:contains|allergens?)\s*:?\s*)(?=\S)(?!(?:less|not|\d|one\s+or\s+more|the\s+following|no)\b)/i;
// "May contain one or more of the following" lists options; it isn't a cross-contact warning.
// "May contains" is a common misprint.
const MAY_CONTAIN = /^may\s+contains?\b(?!\s+one\s+or\s+more\b)/i;
/** Where the ingredients come from: "Flour and malt: origin France". */
const ORIGIN_STATEMENT =
  /^(?:[^,:]{1,40}:\s*)?(?:country\s+of\s+)?origins?\b|\b(?:non-)?EU\s+agriculture\b/i;
/** "Refined sunflower oil is used as a processing aid" names an ingredient and what it's for. */
const USED_AS_STATEMENT = /^(.+?)\s+(?:is|are)\s+(?:used|added)\s+((?:as|to|for)\s+.+)$/i;
/** INS and E-number variants: "501(i)" is a kind of 501. */
const INS_VARIANT = /\b(\d{3,4}[a-z]?)\s*\((?:i{1,3}|iv|vi{0,3}|ix|x)\)/gi;
const FACILITY_STATEMENT =
  /^(?:this\s+product\s+(?:is|was)\s+)?(?:manufactured|made|produced|processed|packed|packaged|prepared)\b.*\b(?:facility|equipment|plant)\b/i;
// A statement that starts mid-sentence, e.g. "..., Sugar CONTAINS: MILK" with no period before it.
const STATEMENT_START =
  /(?:contains\s*:\s*(?=\S)(?!(?:less|not|\d|one\s+or\s+more|the\s+following|no)\b)|allergens?\s*:|may\s+contains?\b(?!\s+one\s+or\s+more\b)|(?:manufactured|made|produced|processed|packed|packaged)\s+(?:in|on)\s+(?:a\s+)?(?:shared\s+|the\s+same\s+)?(?:facility|equipment|plant)\b)/iy;
// "CONTAINS PEANUT INGREDIENTS" in capitals, printed on its own line after a footnote, also starts
// a statement mid-sentence, even without a colon: "*One of the B vitamins CONTAINS PEANUT ...".
const CAPITAL_CONTAINS_START = /CONTAINS\s+(?!(?:LESS|NOT|ONE|THE|NO)\b)[A-Z]{2,}/y;
/** "CONTAINS WHEAT AND SOY INGREDIENTS" names wheat and soy. */
const TRAILING_INGREDIENTS_WORD = /\s+ingredients?$/i;

const PERCENT_HEADER =
  /^(?:contains\s+)?(?:(?:less\s+than|not\s+more\s+than)\s+)?(?:\d+(?:\.\d+)?|one|two|three|four|five)(?:\s*\/\s*\d+\s+of\s+\d+(?:\.\d+)?)?\s*(?:%|percent)\s*(?:or\s+less\s+)?(?:of\b\s*)?(?:each\s+of\s+)?(?:the\s+followings?\s*)?[:\-–—]?\s*/i;
const ALTERNATIVES_HEADER =
  /^(?:may\s+)?(?:contains?\s+|containing\s+)?(?:one\s+or\s+more\s+of\b\s*(?:the\s+followings?)?|the\s+followings?)\s*:?\s*/i;
/** "No." before a number, as in "FD&C Red No. 40", doesn't end a sentence. */
const NUMBER_ABBREVIATION = /\bno$/i;
const LEADING_OR = /^(?:and\s*\/\s*or|or)\s+/i;
const LEADING_AND = /^and\s+/i;
const INNER_OR = /\s+(?:and\s*\/\s*or|or)\s+/i;
const PERCENT_ONLY = /^\d+(?:[.,]\d+)?\s*%$/;
const SOURCE_PREFIX = /^(?:from|as)\s+/i;
// A purpose written without brackets: "silicon dioxide added to prevent caking".
const TRAILING_PURPOSE =
  /\s+((?:added|used)\s+to\s+(?:the\s+)?packag(?:e|ing)\b.*|(?:(?:added|used)\s+)?(?:to|for)\s+(?:protect|preserve|maintain|retain|promote|prevent|help|keep|enhance|improve|stabilize|inhibit|retard|extend|ensure|reduce|control|regulate)\b.*|as\s+(?:an?\s+)?(?:preservatives?|antioxidants?|emulsifiers?|stabilizers?|thickeners?|anti-?caking\s+agents?))$/i;
/** A section header inside the list: "Vitamins and Minerals:", "Filling:", "Masala *Tastemaker®:". */
const SECTION_HEADER = /^[a-z][a-z '&*®™-]{0,40}:\s*/i;
/** A section header straight after a closing bracket, with the comma missing. */
const HEADER_AFTER_GROUP = /\s+(?=[a-z][a-z '&*®™-]{0,40}:)/iy;
/** An item that's only a note on the one before: "vinegar, diluted with water to 5% acidity". */
const NOTE_ITEM =
  /^(?:diluted\s+with\s+water\b|(?:added\s+|used\s+)?to\s+(?:protect|preserve|maintain|retain|promote|prevent|help|keep|enhance|improve|stabilize|inhibit|retard|extend|ensure|reduce|control|regulate)\b)/i;
/**
 * "Maltodextrin and less than 2% of the following: ..." starts a new item at the header. So does
 * "lactose less than 2% of: whey", where the comma is missing.
 */
const AND_PERCENT_HEADER =
  /\s+and\s+(?=(?:contains\s+)?(?:(?:less\s+than|not\s+more\s+than)\s+)?\d+(?:\.\d+)?\s*(?:%|percent)\s*(?:or\s+less\s+)?of\b)|(?<!\b(?:contains?|than))(?<=[^\s,;([{])\s+(?=(?:contains\s+)?(?:(?:less\s+than|not\s+more\s+than)\s+\d+(?:\.\d+)?\s*(?:%|percent)|\d+(?:\.\d+)?\s*(?:%|percent)\s*or\s+less)\s+of\b)/gi;
const PURPOSE =
  /^(?:(?:a|an|as(?:\s+an?)?)\s+)?(?:natural\s+)?(?:mold\s+inhibitors?|(?:if|when)\s+(?:colou?red|used|added|present|needed)\b.*|(?:added\s+|used\s+)?to\s+\w+.*|(?:preserves?|retains?|maintains?|protects?|prevents?|promotes?)\s+\w+.*|diluted\s+with\s+water\b.*|colou?r(?:s|ing)?(?:\s+added)?|preservatives?|freshness\s+preserver|antioxidants?|emulsifiers?|leavening(?:\s+agents?)?|thickeners?|stabilizers?|anti-?caking(?:\s+agents?)?|acidulants?|acidity\s+regulators?|flavou?r\s+enhancers?|dough\s+conditioners?|firming\s+agents?|humectants?|sequestrants?|glazing\s+agents?|processing\s+aids?|release\s+agents?|for\s+(?:\w+\s+)?(?:colou?r|flavou?r|tartness|freshness|texture)|to\s+\w+.*|processed\s+with\s+.+)$/i;

export function parseLabel(raw: string): ParsedLabel {
  const label: ParsedLabel = {
    ingredients: [],
    contains: [],
    mayContain: [],
    notes: [],
    warnings: [],
    structureProblems: [],
  };
  const text = raw
    .replace(/\s+/g, ' ')
    .replace(INGREDIENTS_HEADER, '')
    .replace(INS_VARIANT, '$1')
    .trim();
  label.structureProblems = bracketProblems(text);
  label.warnings.push(...label.structureProblems.map(describeProblem));

  const ingredientSentences: string[] = [];
  for (const sentence of splitSentences(text)) {
    const usedAs = USED_AS_STATEMENT.exec(sentence);
    if (FOOTNOTE.test(sentence)) label.notes.push(clean(sentence, false));
    else if (CONTAINS_NO.test(sentence) || ORIGIN_STATEMENT.test(sentence)) {
      label.notes.push(clean(sentence));
    } else if (CONTAINS_STATEMENT.test(sentence)) {
      label.contains.push(
        ...splitAllergens(
          sentence.replace(ALLERGEN_LEAD, '').replace(TRAILING_INGREDIENTS_WORD, ''),
        ),
      );
    } else if (MAY_CONTAIN.test(sentence) || FACILITY_STATEMENT.test(sentence)) {
      label.mayContain.push(...splitAllergens(stripCrossContactLead(sentence)));
    } else if (usedAs) ingredientSentences.push(`${usedAs[1]} (${usedAs[2]})`);
    else ingredientSentences.push(sentence);
  }

  const list = parseList(ingredientSentences.join(', '));
  label.ingredients = list.items;
  if (list.alternatives) {
    label.warnings.push('an "or" list at the top level was treated as all present');
  }
  return label;
}

interface ParsedList {
  items: ParsedIngredient[];
  /** The list is a set of options rather than everything present. */
  alternatives: boolean;
}

function parseList(text: string): ParsedList {
  const items: ParsedIngredient[] = [];
  let alternatives = false;
  // The items after a section header are its sub-ingredients, up to the next header.
  let section: ParsedIngredient | undefined;
  const separated = text.replace(AND_PERCENT_HEADER, ', ');
  for (const part of splitTopLevel(separated, separatorAt)) {
    const list = section?.children ?? items;
    const previous = list.at(-1);
    if (previous && NOTE_ITEM.test(part.trim())) {
      previous.purpose ??= clean(part).toLowerCase();
      continue;
    }
    const parsed = parseItem(part);
    for (const item of parsed.items) {
      if (item.section) {
        section = item;
        items.push(item);
      } else (section?.children ?? items).push(item);
    }
    if (section) section.childrenAreAlternatives ||= parsed.alternativesMarker;
    else alternatives ||= parsed.alternativesMarker;
  }
  return { items, alternatives };
}

/** Commas and semicolons separate items, and so does a section header after a closing bracket. */
function separatorAt(text: string, i: number): number {
  if (text[i] === ',' || text[i] === ';') return 1;
  if (!CLOSERS.has(text.charAt(i - 1))) return 0;
  HEADER_AFTER_GROUP.lastIndex = i;
  return HEADER_AFTER_GROUP.exec(text)?.[0].length ?? 0;
}

interface ParsedItem {
  items: ParsedIngredient[];
  /** The item started with "or"/"and/or" or an "one or more of" header. */
  alternativesMarker: boolean;
}

function parseItem(raw: string): ParsedItem {
  let s = raw.trim();
  let alternativesMarker = false;

  if (LEADING_OR.test(s)) {
    alternativesMarker = true;
    s = s.replace(LEADING_OR, '');
  } else s = s.replace(LEADING_AND, '');
  s = s.replace(PERCENT_HEADER, '');
  if (ALTERNATIVES_HEADER.test(s)) {
    alternativesMarker = true;
    s = s.replace(ALTERNATIVES_HEADER, '');
  }
  const header = SECTION_HEADER.exec(s)?.[0];
  if (header) s = s.slice(header.length);
  const headerText = header === undefined ? undefined : clean(header.replace(/:\s*$/, ''));
  // "Emulsifier: soy lecithin" says what the next ingredient is for, rather than starting a section.
  const purposeHeader = headerText !== undefined && PURPOSE.test(headerText);

  const { outside, groups } = extractGroups(s);
  const node: ParsedIngredient = {
    text: clean(outside),
    children: [],
    childrenAreAlternatives: false,
  };
  const trailing = TRAILING_PURPOSE.exec(node.text);
  if (trailing) {
    node.text = clean(node.text.slice(0, trailing.index));
    node.purpose = clean(trailing[1]!).toLowerCase();
  }

  for (const group of groups) {
    const inner = group.trim();
    if (inner === '' || PERCENT_ONLY.test(inner)) continue;
    if (PURPOSE.test(inner)) {
      node.purpose = clean(inner).toLowerCase();
      continue;
    }
    const sub = parseList(inner.replace(SOURCE_PREFIX, ''));
    const only = sub.items[0];
    // "(Canola and/or Sunflower Oil)": the options become this ingredient's children.
    if (sub.items.length === 1 && only && only.childrenAreAlternatives && isOptionSplit(only)) {
      node.children.push(...only.children);
      node.childrenAreAlternatives = true;
    } else {
      node.children.push(...sub.items);
      node.childrenAreAlternatives ||= sub.alternatives;
    }
  }

  // "Lard and/or Soybean Oil" or "Corn or Canola Oil" with no brackets: the options are children.
  if (groups.length === 0 && INNER_OR.test(node.text)) {
    node.children = node.text
      .split(INNER_OR)
      .map((part) => ({ text: clean(part), children: [], childrenAreAlternatives: false }))
      .filter((child) => child.text !== '');
    node.childrenAreAlternatives = node.children.length > 1;
    if (node.childrenAreAlternatives) node.optionsInName = true;
  }

  if (purposeHeader) node.purpose ??= headerText.toLowerCase();
  const items = node.text === '' ? node.children : [node];
  if (headerText !== undefined && !purposeHeader) {
    items.unshift({
      text: headerText,
      children: [],
      childrenAreAlternatives: false,
      section: true,
    });
  }
  return { items, alternativesMarker };
}

function isOptionSplit(node: ParsedIngredient): boolean {
  return INNER_OR.test(node.text) && node.children.every((c) => c.children.length === 0);
}

/** Splits at depth-0 positions where `separatorAt` returns a length. */
function splitTopLevel(text: string, separatorAt: (text: string, i: number) => number): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    if (OPENERS.has(ch)) depth++;
    else if (CLOSERS.has(ch)) depth = Math.max(0, depth - 1);
    else if (depth === 0) {
      const length = separatorAt(text, i);
      if (length > 0) {
        parts.push(text.slice(start, i));
        start = i + length;
        i += length - 1;
      }
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/** Splits at depth-0 periods followed by a space, and before statements that start mid-sentence. */
function splitSentences(text: string): string[] {
  const sentences: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    if (OPENERS.has(ch)) depth++;
    else if (CLOSERS.has(ch)) depth = Math.max(0, depth - 1);
    else if (depth > 0) continue;
    else if (
      ch === '.' &&
      (i + 1 === text.length || /\s/.test(text.charAt(i + 1))) &&
      !(NUMBER_ABBREVIATION.test(text.slice(start, i)) && /^\s+\d/.test(text.slice(i + 1)))
    ) {
      sentences.push(text.slice(start, i));
      start = i + 1;
    } else if (i > start && /[\s,;]/.test(text.charAt(i - 1))) {
      STATEMENT_START.lastIndex = i;
      CAPITAL_CONTAINS_START.lastIndex = i;
      if (STATEMENT_START.test(text) || CAPITAL_CONTAINS_START.test(text)) {
        sentences.push(text.slice(start, i));
        start = i;
      }
    }
  }
  sentences.push(text.slice(start));
  return sentences.map((s) => s.trim().replace(/[\s,;]+$/, '')).filter((s) => s !== '');
}

/** The text outside depth-0 brackets, and the contents of each depth-0 bracket group. */
function extractGroups(s: string): { outside: string; groups: string[] } {
  let depth = 0;
  let outside = '';
  let current = '';
  const groups: string[] = [];
  for (const ch of s) {
    if (OPENERS.has(ch)) {
      if (depth > 0) current += ch;
      else current = '';
      depth++;
    } else if (CLOSERS.has(ch)) {
      if (depth === 0) continue; // an extra closer; reported by bracketProblems
      depth--;
      if (depth === 0) groups.push(current);
      else current += ch;
    } else if (depth > 0) current += ch;
    else outside += ch;
  }
  if (depth > 0) groups.push(current); // unclosed; reported by bracketProblems
  return { outside, groups };
}

/**
 * The bracket problems in the text. A closing bracket of the wrong kind still closes the open one,
 * the way the rest of the parser reads it, but it's a problem too.
 */
function bracketProblems(text: string): StructureProblem[] {
  const problems: StructureProblem[] = [];
  const open: string[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    if (OPENERS.has(ch)) open.push(ch);
    else if (CLOSERS.has(ch)) {
      const opened = open.pop();
      if (opened === undefined) {
        problems.push({ kind: 'extra_bracket', bracket: ch, position: i + 1 });
      } else if (CLOSER_FOR[opened] !== ch) {
        problems.push({ kind: 'mismatched_bracket', opened, closed: ch, position: i + 1 });
      }
    }
  }
  if (open.length > 0) problems.push({ kind: 'unclosed_bracket', count: open.length });
  return problems;
}

function describeProblem(problem: StructureProblem): string {
  switch (problem.kind) {
    case 'extra_bracket':
      return `extra "${problem.bracket}" at position ${problem.position}`;
    case 'mismatched_bracket':
      return `"${problem.closed}" at position ${problem.position} closes "${problem.opened}"`;
    case 'unclosed_bracket':
      return `${problem.count} unclosed bracket${problem.count > 1 ? 's' : ''}`;
  }
}

/** "May contain traces of peanuts" and "Made in a facility that also processes peanuts" → "peanuts". */
function stripCrossContactLead(sentence: string): string {
  if (MAY_CONTAIN.test(sentence)) {
    return sentence.replace(/^may\s+contains?\s*(?:traces?\s+of\s*)?:?\s*/i, '');
  }
  const lead =
    /\b(?:also\s+)?(?:processes|handles|uses|manufactures|packages|produces)\b\s*:?\s*|\bwith\s*:?\s*/i.exec(
      sentence,
    );
  return lead ? sentence.slice(lead.index + lead[0].length) : sentence;
}

/**
 * "Milk, Wheat and Soy" → ["Milk", "Wheat", "Soy"], keeping "Tree Nuts (Almonds, Cashews)" whole.
 * An Oxford comma ("Sesame, and Soy") leaves no "and" behind.
 */
function splitAllergens(text: string): string[] {
  const separator = /\s*(?:,|;|&|\band\b|\bor\b)\s*/iy;
  return splitTopLevel(text, (t, i) => {
    if (!/[,;&\s]/.test(t.charAt(i))) return 0;
    separator.lastIndex = i;
    const match = separator.exec(t);
    return match ? match[0].length : 0;
  })
    .map((part) => clean(part).replace(/^(?:and|or)\s+/i, ''))
    .filter((part) => part !== '');
}

function clean(s: string, stripMarks = true): string {
  const tidy = s.replace(/\s+/g, ' ').trim();
  return (
    stripMarks ? tidy.replace(/^[*†‡\s]+|[*†‡\s.:;,]+$/g, '') : tidy.replace(/[\s.]+$/, '')
  ).trim();
}
