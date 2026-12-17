/**
 * Turns a label's ingredient text into a tree, and pulls out the allergen and cross-contact
 * statements. It only finds structure: matching ingredients to the database is the matcher's job.
 *
 * Known limits:
 * - "and" never splits ingredients, so "mono- and diglycerides" stays whole. A joined phrase such
 *   as "citric acid and ascorbic acid" is left for the matcher to split.
 * - Outside brackets, a period followed by a space ends a sentence, so an abbreviation like
 *   "vit. b12" splits.
 * - A country whose name is also another word ("Turkey", "Malta") is read as a place only straight
 *   after "product of" and the like, so "Product of USA, Turkey" keeps a turkey ingredient: when
 *   in doubt, an item stays an ingredient.
 */
import { tidySpacing } from '../rules/fingerprint.ts';
import { isPlace } from './places.ts';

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
   * True when the name goes on after its parentheses, as in "glycerin (vegetable) enzymes". They
   * aren't about the last thing in it then.
   */
  continuesAfterBrackets?: boolean;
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
 * is never Yes. Positions are in the tidied text, counting from 1.
 * - `unclosed_bracket`: `count` brackets never close, as in "salt (water".
 * - `extra_bracket`: a closing `bracket` with nothing to close, at `position`, as in "salt),
 *   sugar".
 * - `mismatched_bracket`: a bracket `closed` at `position` that doesn't match the one `opened`,
 *   as in "salt (sugar]". The parser reads it as closing that bracket.
 * - `statement_runs_on`: a bracket in a statement that isn't judged as ingredients, such as a "May
 *   contain" warning or a footnote, hides where the statement ends. The text from `position`,
 *   which may be ingredients, was read as part of it: "may contain milk (and eggs. gelatin)".
 *
 * Only the text judged as ingredients counts, apart from `statement_runs_on`: a stray bracket in a
 * "May contain" warning, a footnote or the allergen statement hides nothing. (The judge doesn't
 * trust an allergen statement whose own brackets don't match up.)
 */
export type StructureProblem =
  | { kind: 'unclosed_bracket'; count: number }
  | { kind: 'extra_bracket'; bracket: string; position: number }
  | { kind: 'mismatched_bracket'; opened: string; closed: string; position: number }
  | { kind: 'statement_runs_on'; position: number };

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
/**
 * Where the ingredients come from: "Flour and malt: origin France", "EU/non-EU Agriculture". Only
 * at the start of a sentence: "Gelatin, Cocoa (EU Agriculture)" is a list, and setting it aside as
 * a note would hide the gelatin.
 */
const ORIGIN_STATEMENT =
  /^(?:[^,:]{1,40}:\s*)?(?:(?:country\s+of\s+)?origins?\b|(?:non-)?EU(?:\s*\/\s*non-EU)?\s+agriculture\b)/i;
/**
 * Where a product or ingredient comes from, printed as a list item: "Product of Vietnam", "Made in
 * U.S.A.", "Imported from Italy", "Country of origin: India". It's a note only when countries
 * follow, so "packed in pork casing", "product of animal origin" and "made in a facility that ..."
 * stay what they are.
 */
const ORIGIN_LEAD =
  /^(?:(?:products?|produce)\s+of|(?:made|grown|packed|processed|produced|harvested)\s+in|imported\s+from|(?:country\s+of\s+)?origin\s*:?)\s+/i;
/**
 * The leads that can only name a country, after which a country that's also a food counts too.
 * "Made in turkey" or "packed in turkey" can say what a food was cooked or packed in, and a bare
 * "Origin: turkey" can name an animal source.
 */
const COUNTRY_ONLY_LEAD =
  /^(?:(?:products?|produce)\s+of|country\s+of\s+origin|imported\s+from|grown\s+in)\b/i;
/** Words that say where something comes from, after a semicolon in an origin statement. */
const ORIGIN_WORDS =
  /\b(?:origins?|(?:non-)?EU|agriculture|(?:products?|produce)\s+of|(?:made|grown)\s+in|imported\s+from)\b/i;
/** Between countries: "Brazil and Vietnam", "USA or Mexico", "U.S./Canada". */
const PLACE_SEPARATOR = /\s*(?:\band\s*\/\s*or\b|\band\b|\bor\b|&|\/)\s*/i;
/** "Refined sunflower oil is used as a processing aid" names an ingredient and what it's for. */
const USED_AS_STATEMENT = /^(.+?)\s+(?:is|are)\s+(?:used|added)\s+((?:as|to|for)\s+.+)$/i;
/** INS and E-number variants: "501(i)" is a kind of 501. */
const INS_VARIANT = /\b(\d{3,4}[a-z]?)\s*\((?:i{1,3}|iv|vi{0,3}|ix|x)\)/gi;
/**
 * The same variants without brackets, as Indian labels also print them: "INS 500ii", "E170i" or
 * "(503 ii)". Only right after "INS" or "E", or where an item starts, so "Salt 500ii" stays as it
 * is. With a space, a lone "i" or "v" isn't read as one.
 */
const INS_VARIANT_UNBRACKETED =
  /(?<=(?:\b(?:INS|E)[\s-]*|[([{,;&]\s*|^))(\d{3,4}[a-h]?)(?:i{1,3}|iv|vi{0,3}|\s+(?:ii|iii|iv|vi))\b/gi;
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
  // Everything after this reads only the tidied text, so the label fingerprint, which hashes it,
  // changes whenever what the parser reads could.
  const text = tidySpacing(raw)
    .replace(INGREDIENTS_HEADER, '')
    .replace(INS_VARIANT, '$1')
    .replace(INS_VARIANT_UNBRACKETED, '$1')
    .trim();
  // Every bracket problem goes in the warnings, but only those that can hide or misplace an
  // ingredient are structure problems: those in the ingredient sentences, and a statement that
  // swallowed what may be ingredients.
  label.warnings.push(...bracketProblems(text).map(describeProblem));

  const ingredientSentences: string[] = [];
  for (const { text: sentence, start } of splitSentences(text)) {
    const kind = sentenceKind(sentence);
    if (kind === 'ingredients') {
      const usedAs = USED_AS_STATEMENT.exec(sentence);
      ingredientSentences.push(usedAs ? `${usedAs[1]} (${usedAs[2]})` : sentence);
      label.structureProblems.push(...bracketProblems(sentence, start));
      continue;
    }
    if (kind === 'footnote') label.notes.push(clean(sentence, false));
    else if (kind === 'note') label.notes.push(clean(sentence));
    else if (kind === 'contains') {
      label.contains.push(
        ...splitAllergens(
          sentence.replace(ALLERGEN_LEAD, '').replace(TRAILING_INGREDIENTS_WORD, ''),
        ),
      );
    } else {
      const warned = crossContactItems(sentence);
      if (warned === null) label.notes.push(clean(sentence));
      else label.mayContain.push(...splitAllergens(warned));
    }
    const runOn = swallowedIngredients(sentence, start);
    if (runOn) {
      label.structureProblems.push(runOn);
      label.warnings.push(describeProblem(runOn));
    }
  }

  // A semicolon between sentences separates items like a comma, but ends an origin note's list of
  // countries: "Product of Canada. Contains: Soy. Malta." keeps the Malta.
  const list = parseList(ingredientSentences.join('; '));
  label.ingredients = list.items;
  label.notes.push(...list.notes);
  if (list.alternatives) {
    label.warnings.push('an "or" list at the top level was treated as all present');
  }
  return label;
}

/**
 * Whether a sentence has a comma outside brackets, or a semicolon followed by something other than
 * where things come from. An origin statement like that is a list, not a note: "EU Agriculture,
 * Gelatin" and "Country of origin: India; Pork" mustn't hide the gelatin or the pork, while "Flour
 * and malt: origin France; herbs EU/non-EU" is a note.
 */
function hasListComma(sentence: string): boolean {
  let depth = 0;
  let segment = 0;
  for (let i = 0; i <= sentence.length; i++) {
    const ch = sentence.charAt(i);
    if (OPENERS.has(ch)) depth++;
    else if (CLOSERS.has(ch)) depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) return true;
    else if ((ch === ';' && depth === 0) || i === sentence.length) {
      if (segment > 0 && !ORIGIN_WORDS.test(sentence.slice(segment, i))) return true;
      segment = i + 1;
    }
  }
  return false;
}

/**
 * What a sentence is: a footnote, another note (where the ingredients come from, "Contains no"),
 * the allergen statement, a cross-contact warning, or ingredients.
 */
function sentenceKind(
  sentence: string,
): 'footnote' | 'note' | 'contains' | 'may_contain' | 'ingredients' {
  if (FOOTNOTE.test(sentence)) return 'footnote';
  if (CONTAINS_NO.test(sentence) || (ORIGIN_STATEMENT.test(sentence) && !hasListComma(sentence))) {
    return 'note';
  }
  if (CONTAINS_STATEMENT.test(sentence)) return 'contains';
  if (MAY_CONTAIN.test(sentence) || FACILITY_STATEMENT.test(sentence)) return 'may_contain';
  return 'ingredients';
}

interface ParsedList {
  items: ParsedIngredient[];
  /** The list is a set of options rather than everything present. */
  alternatives: boolean;
  /** Where the product or its ingredients come from: "Product of Brazil, India". */
  notes: string[];
}

function parseList(text: string): ParsedList {
  const items: ParsedIngredient[] = [];
  const notes: string[] = [];
  let alternatives = false;
  // The items after a section header are its sub-ingredients, up to the next header.
  let section: ParsedIngredient | undefined;
  // An origin note takes the countries listed after it, with commas between them: "Product of
  // Brazil, India, Vietnam". A semicolon or a new sentence ends it.
  let originOpen = false;
  const separated = text.replace(AND_PERCENT_HEADER, ', ');
  const before: string[] = [];
  const parts = splitTopLevel(separated, separatorAt, before);
  for (const [index, part] of parts.entries()) {
    const origin = originNote(part);
    if (origin !== undefined) {
      notes.push(origin);
      originOpen = true;
      // "Country of origin: India" looks like a section header, so it ends a section, as a header
      // would. "Product of France" doesn't: the items after it stay in theirs.
      if (part.includes(':')) section = undefined;
      continue;
    }
    if (originOpen && before[index] === ',' && onlyPlaces(part)) {
      notes[notes.length - 1] += `, ${clean(part)}`;
      continue;
    }
    // A note on the ingredient before can't reach back past an origin note: in "Salt. Product of
    // Canada. Added to preserve freshness with pork gelatin." it isn't about the salt.
    const followsOrigin = originOpen;
    originOpen = false;
    const list = section?.children ?? items;
    const previous = list.at(-1);
    if (previous && !followsOrigin && NOTE_ITEM.test(part.trim())) {
      previous.purpose ??= clean(part).toLowerCase();
      continue;
    }
    const parsed = parseItem(part);
    notes.push(...parsed.notes);
    for (const item of parsed.items) {
      if (item.section) {
        section = item;
        items.push(item);
      } else (section?.children ?? items).push(item);
    }
    if (section) section.childrenAreAlternatives ||= parsed.alternativesMarker;
    else alternatives ||= parsed.alternativesMarker;
  }
  return { items, alternatives, notes };
}

/**
 * The note an origin item makes, or undefined: "Product of Brazil", "Made in U.S.A. and Canada".
 * Only a plain item: "Product of Turkey:" is a section header, and brackets hold sub-ingredients.
 *
 * A country that's also a food ("Turkey", "Chile") counts only straight after a lead that can only
 * name a country ("Product of Turkey"), and without "the".
 */
function originNote(part: string): string | undefined {
  const raw = part.trim().replace(/^[*†‡\s]+/, '');
  const lead = ORIGIN_LEAD.exec(raw);
  if (!lead) return undefined;
  const places = raw.slice(lead[0].length);
  if (/[:()[\]{}]/.test(places)) return undefined;
  const [first, ...rest] = placeNames(clean(places));
  const ambiguous = COUNTRY_ONLY_LEAD.test(lead[0]) && !/^the\s/i.test(first ?? '');
  return first !== undefined && isPlace(first, ambiguous) && rest.every((p) => isPlace(p, false))
    ? clean(raw)
    : undefined;
}

/**
 * Whether an item only names countries that are no other kind of word: "India", "Peru and
 * Ecuador". Not a header ("Togo:") or anything in brackets.
 */
function onlyPlaces(part: string): boolean {
  if (/[:()[\]{}]/.test(part)) return false;
  const names = placeNames(clean(part));
  return names.length > 0 && names.every((p) => isPlace(p, false));
}

/**
 * "Brazil and Vietnam" → ["Brazil", "Vietnam"]; "Trinidad and Tobago" stays one name. Nothing, if
 * a place is missing, as in "Product of / Turkey": the first name has to be right after the lead.
 */
function placeNames(text: string): string[] {
  const whole = text.trim();
  if (isPlace(whole, true)) return [whole];
  const names = whole.split(PLACE_SEPARATOR).map((p) => p.trim());
  return names.includes('') ? [] : names;
}

/**
 * Commas and semicolons separate items, and so do a period printed for a comma and a section header
 * after a closing bracket.
 */
function separatorAt(text: string, i: number): number {
  if (text[i] === ',' || text[i] === ';' || isPeriodForComma(text, i)) return 1;
  if (!CLOSERS.has(text.charAt(i - 1))) return 0;
  HEADER_AFTER_GROUP.lastIndex = i;
  return HEADER_AFTER_GROUP.exec(text)?.[0].length ?? 0;
}

/**
 * Whether the period at `i` stands where a comma should: "cheese (milk. salt. enzymes)". Outside
 * brackets a period has already ended the sentence, so this is for the ones inside. It isn't one
 * when it belongs to a number ("3. 5%", "Red No. 40"), an initial ("L. acidophilus", "F.D. & C.") or
 * an abbreviation ("vit. B6"). When in doubt the words stay together: the matcher still finds each
 * ingredient in them.
 *
 * Nor before words about the items around them, which would change what those mean: "or soybean oil"
 * and "one or more of" make a whole list options, "contains soy" makes it a partial one, and "diluted
 * with water and gelatin" would be set aside as a note.
 */
function isPeriodForComma(text: string, i: number): boolean {
  if (text[i] !== '.') return false;
  const rest = text.slice(i + 1);
  if (!/^\s+[*†‡]?\p{L}/u.test(rest) || /^\s+no\.?\s*#?\d/i.test(rest)) return false;
  const next = rest.trimStart();
  if (LEADING_OR.test(next) || ALTERNATIVES_HEADER.test(next) || NOTE_ITEM.test(next)) return false;
  if (/^contain/i.test(next) && !PERCENT_HEADER.test(next)) return false;
  const word = /[\p{L}\p{N}]*$/u.exec(text.slice(Math.max(0, i - 40), i))![0].toLowerCase();
  if (word === '') return /[)\]}*†‡%®™]/.test(text.charAt(i - 1));
  return /\d/.test(word) || (word.length > 2 && !ABBREVIATIONS.has(word));
}

/** Short forms printed with a period, from the lists in our data. Two letters or fewer always are. */
const ABBREVIATIONS = new Set(
  (
    'alc alum approx art artif bifido biovar choc comp conc dehyd dist emuls evap ext flv fract hyd ' +
    'hydr hydrog inc incl max med mfg min mono mtn nat natl org part past phos pot spp ssp ' +
    'std subsp usp var veg vit vits vol'
  ).split(' '),
);

interface ParsedItem {
  items: ParsedIngredient[];
  /** The item started with "or"/"and/or" or an "one or more of" header. */
  alternativesMarker: boolean;
  /** Origin notes from its brackets: "Green peas (Product of Malaysia)". */
  notes: string[];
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

  const { outside, groups, continues } = extractGroups(s);
  const node: ParsedIngredient = {
    text: clean(outside),
    children: [],
    childrenAreAlternatives: false,
    ...(continues && { continuesAfterBrackets: true }),
  };
  const trailing = TRAILING_PURPOSE.exec(node.text);
  if (trailing) {
    node.text = clean(node.text.slice(0, trailing.index));
    node.purpose = clean(trailing[1]!).toLowerCase();
  }

  const notes: string[] = [];
  for (const group of groups) {
    const inner = group.trim();
    if (inner === '' || PERCENT_ONLY.test(inner)) continue;
    if (PURPOSE.test(inner)) {
      node.purpose = clean(inner).toLowerCase();
      continue;
    }
    const sub = parseList(inner.replace(SOURCE_PREFIX, ''));
    notes.push(...sub.notes);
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
  return { items, alternativesMarker, notes };
}

function isOptionSplit(node: ParsedIngredient): boolean {
  return INNER_OR.test(node.text) && node.children.every((c) => c.children.length === 0);
}

/** Splits at depth-0 positions where `separatorAt` returns a length. */
function splitTopLevel(
  text: string,
  separatorAt: (text: string, i: number) => number,
  /** Filled with the separator before each part: "" for the first, then "," or ";" and so on. */
  before?: string[],
): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  let separator = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    if (OPENERS.has(ch)) depth++;
    else if (CLOSERS.has(ch)) depth = Math.max(0, depth - 1);
    else if (depth === 0) {
      const length = separatorAt(text, i);
      if (length > 0) {
        parts.push(text.slice(start, i));
        before?.push(separator);
        separator = text.slice(i, i + length);
        start = i + length;
        i += length - 1;
      }
    }
  }
  parts.push(text.slice(start));
  before?.push(separator);
  return parts;
}

interface Sentence {
  text: string;
  /** Where it starts in the text it was split from, counting from 0. */
  start: number;
}

/** Splits at depth-0 periods followed by a space, and before statements that start mid-sentence. */
function splitSentences(text: string): Sentence[] {
  const sentences: Sentence[] = [];
  const add = (from: number, to: number) => {
    const raw = text.slice(from, to);
    const sentence = raw.trim().replace(/[\s,;]+$/, '');
    if (sentence !== '') {
      sentences.push({ text: sentence, start: from + raw.length - raw.trimStart().length });
    }
  };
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
      add(start, i);
      start = i + 1;
    } else if (i > start && /[\s,;]/.test(text.charAt(i - 1))) {
      STATEMENT_START.lastIndex = i;
      CAPITAL_CONTAINS_START.lastIndex = i;
      if (STATEMENT_START.test(text) || CAPITAL_CONTAINS_START.test(text)) {
        add(start, i);
        start = i;
      }
    }
  }
  add(start, text.length);
  return sentences;
}

/** The text outside depth-0 brackets, and the contents of each depth-0 bracket group. */
/** `continues`: whether there are words after a group, outside brackets. */
function extractGroups(s: string): { outside: string; groups: string[]; continues: boolean } {
  let depth = 0;
  let outside = '';
  let current = '';
  let continues = false;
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
    else {
      outside += ch;
      if (groups.length > 0 && /\p{L}/u.test(ch)) continues = true;
    }
  }
  if (depth > 0) groups.push(current); // unclosed; reported by bracketProblems
  return { outside, groups, continues };
}

/**
 * The bracket problems in the text, which starts at `offset` in the tidied text. A closing bracket
 * of the wrong kind still closes the open one, the way the rest of the parser reads it, but it's a
 * problem too.
 */
function bracketProblems(text: string, offset = 0): StructureProblem[] {
  const problems: StructureProblem[] = [];
  const open: string[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    const position = offset + i + 1;
    if (OPENERS.has(ch)) open.push(ch);
    else if (CLOSERS.has(ch)) {
      const opened = open.pop();
      if (opened === undefined) problems.push({ kind: 'extra_bracket', bracket: ch, position });
      else if (CLOSER_FOR[opened] !== ch) {
        problems.push({ kind: 'mismatched_bracket', opened, closed: ch, position });
      }
    }
  }
  if (open.length > 0) problems.push({ kind: 'unclosed_bracket', count: open.length });
  return problems;
}

/**
 * Whether the brackets in a statement that isn't judged as ingredients hide where it ends, and
 * what follows would be judged as ingredients. Read without its brackets, "may contain milk (and
 * eggs. gelatin)" goes on to "gelatin", which may be an ingredient the warning swallowed. A stray
 * bracket that hides nothing, as in "may contain milk (", doesn't matter. `offset`: where the
 * statement starts in the tidied text.
 */
function swallowedIngredients(sentence: string, offset: number): StructureProblem | undefined {
  if (!/[()[\]{}]/.test(sentence)) return undefined;
  const swallowed = splitSentences(sentence.replace(/[()[\]{}]/g, ' '))
    .slice(1)
    .find((s) => sentenceKind(s.text) === 'ingredients');
  return swallowed && { kind: 'statement_runs_on', position: offset + swallowed.start + 1 };
}

function describeProblem(problem: StructureProblem): string {
  switch (problem.kind) {
    case 'extra_bracket':
      return `extra "${problem.bracket}" at position ${problem.position}`;
    case 'mismatched_bracket':
      return `"${problem.closed}" at position ${problem.position} closes "${problem.opened}"`;
    case 'unclosed_bracket':
      return `${problem.count} unclosed bracket${problem.count > 1 ? 's' : ''}`;
    case 'statement_runs_on':
      return `a bracket hides where a statement ends, at position ${problem.position}`;
  }
}

/** "May contain traces of peanuts" and "Made in a facility that also processes peanuts" → "peanuts". */
/**
 * What a cross-contact statement warns about: "May contain peanuts" and "Made in a facility that
 * also processes peanuts" both give "peanuts". A facility statement that names nothing it shares
 * ("Made in a peanut-free facility", "Packaged in a facility"), or says what it doesn't share ("...
 * that never processes peanuts", "... with no peanuts"), warns about nothing: null, so it's a note,
 * and the app never lists "peanut-free facility" as something the product may contain.
 */
function crossContactItems(sentence: string): string | null {
  if (MAY_CONTAIN.test(sentence)) {
    return sentence.replace(/^may\s+contains?\s*(?:traces?\s+of\s*)?:?\s*/i, '');
  }
  const lead = CROSS_CONTACT_LEAD.exec(sentence);
  if (!lead || NEGATION.test(sentence.slice(0, lead.index))) return null;
  const items = sentence.slice(lead.index + lead[0].length);
  return /^(?:no|none)\b/i.test(items) ? null : items;
}

const CROSS_CONTACT_LEAD =
  /\b(?:also\s+)?(?:processes|handles|uses|manufactures|makes|packages|produces)\b\s*:?\s*|\bwith\s*:?\s*/i;
const NEGATION = /\b(?:not|never|no|without)\b|n['’]t\b/i;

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
