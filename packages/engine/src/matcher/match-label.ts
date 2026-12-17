import { knowledgeBase as bundledKnowledgeBase } from '../knowledge-base/index.ts';
import type { Ingredient, KnowledgeBase, Qualifier } from '../knowledge-base/types.ts';
import type { ParsedIngredient, ParsedLabel } from '../parser/parse-label.ts';
import { isBareENumber, phraseKey, tokenize, type Token } from './normalize.ts';

export interface AppliedQualifier {
  /** The words on the label, e.g. "soy", or "soy / sunflower" for "soy and/or sunflower lecithin". */
  text: string;
  /** Qualifier ids. Several mean "one of these". */
  ids: string[];
  /** Whether it ruled out any sources. It doesn't when it doesn't apply, like "organic" on whey. */
  narrowed: boolean;
}

export interface IngredientMatch {
  ingredientId: string;
  /** The database spelling that matched, e.g. "cocoa butter". */
  alias: string;
  /** The label words it covered. */
  text: string;
  alwaysContains: string[];
  /** The database's "may come from" list, after qualifiers. */
  mayComeFrom: string[];
  qualifiers: AppliedQualifier[];
}

/**
 * - `matched`: every word was recognized.
 * - `partial`: something matched, but some words weren't recognized ("salt" in "garlic salt").
 * - `unknown`: nothing in the ingredient database matched.
 * - `qualifier`: a parenthetical that only describes its parent, like "soy" in "lecithin (soy)".
 * - `section`: a section header like "Filling:" that names no ingredient.
 */
export type MatchStatus = 'matched' | 'partial' | 'unknown' | 'qualifier' | 'section';

export interface MatchedIngredient {
  /** The ingredient as printed, without its parenthetical. */
  text: string;
  purpose?: string;
  status: MatchStatus;
  matches: IngredientMatch[];
  /** Words that are neither ingredient spellings nor known qualifiers or descriptors. */
  unrecognized: string[];
  /** Qualifiers that contradicted the ingredient and were ignored. */
  warnings: string[];
  children: MatchedIngredient[];
  childrenAreAlternatives: boolean;
  /** True when the name itself lists the options, as in "lard and/or soybean oil". */
  optionsInName?: boolean;
  /** True for a section header like "Filling:". It can still name an ingredient. */
  section?: boolean;
}

export interface MatchedLabel extends Omit<ParsedLabel, 'ingredients'> {
  ingredients: MatchedIngredient[];
}

/**
 * Finds each parsed ingredient in the ingredient database. The longest spelling wins, so "cocoa
 * butter" isn't butter, and qualifiers like "soy" in "soy lecithin" narrow where it can come from.
 * Anything that doesn't match is marked `unknown`.
 */
export function matchLabel(
  label: ParsedLabel,
  kb: KnowledgeBase = bundledKnowledgeBase,
): MatchedLabel {
  const index = indexFor(kb);
  return { ...label, ingredients: matchItems(label.ingredients, index) };
}

// --- Index ---

interface AliasPhrase {
  tokens: string[];
  ingredient: Ingredient;
  alias: string;
}

/** A qualifier's or descriptor's words. Descriptors have no qualifier. */
interface WordPhrase {
  tokens: string[];
  qualifier?: Qualifier;
}

interface MatchIndex {
  aliases: Map<string, AliasPhrase[]>;
  words: Map<string, WordPhrase[]>;
  /** One-word qualifiers, which can sit inside a spelling: "corn" in "modified corn starch". */
  innerQualifiers: Map<string, Qualifier>;
  /**
   * Spellings that are also qualifier words, by their normalized form. "Corn" on its own is corn,
   * but in "corn maltodextrin" it says where the maltodextrin comes from.
   */
  dual: Map<string, Qualifier>;
  qualifiers: Map<string, Qualifier>;
}

const indexes = new WeakMap<KnowledgeBase, MatchIndex>();

function indexFor(kb: KnowledgeBase): MatchIndex {
  let index = indexes.get(kb);
  if (!index) {
    index = buildIndex(kb);
    indexes.set(kb, index);
  }
  return index;
}

function buildIndex(kb: KnowledgeBase): MatchIndex {
  const aliases = new Map<string, AliasPhrase[]>();
  const words = new Map<string, WordPhrase[]>();
  const innerQualifiers = new Map<string, Qualifier>();
  // Phrases are filed under their first word, longest first.
  const add = <T extends { tokens: string[] }>(map: Map<string, T[]>, phrase: T) => {
    const first = phrase.tokens[0];
    if (first === undefined) return;
    const list = map.get(first) ?? [];
    list.push(phrase);
    list.sort((a, b) => b.tokens.length - a.tokens.length);
    map.set(first, list);
  };

  for (const ingredient of kb.ingredients) {
    for (const alias of ingredient.aliases)
      add(aliases, { tokens: norms(alias), ingredient, alias });
  }
  for (const qualifier of kb.qualifiers) {
    for (const word of qualifier.words) {
      const tokens = norms(word);
      add(words, { tokens, qualifier });
      if (tokens.length === 1) innerQualifiers.set(tokens[0]!, qualifier);
    }
  }
  for (const word of kb.descriptors) add(words, { tokens: norms(word) });

  const qualifierWords = new Map(
    kb.qualifiers.flatMap((q) => q.words.map((w) => [norms(w).join(' '), q] as const)),
  );
  const dual = new Map<string, Qualifier>();
  for (const list of aliases.values()) {
    for (const phrase of list) {
      const key = phrase.tokens.join(' ');
      const qualifier = qualifierWords.get(key);
      if (qualifier) dual.set(key, qualifier);
    }
  }

  return {
    aliases,
    words,
    innerQualifiers,
    dual,
    qualifiers: new Map(kb.qualifiers.map((q) => [q.id, q])),
  };
}

function norms(text: string): string[] {
  return tokenize(text).map((t) => t.norm);
}

/** Words that join two things. A qualifier never reaches across them. */
const CONNECTORS = new Set(['and', 'or', 'with', 'plus'].flatMap(norms));

/** Grammar words that never change what an ingredient is: "lecithin from soy", "peaches in juice". */
const LINKING_WORDS = new Set(
  [
    'from',
    'of',
    'as',
    'in',
    'for',
    'to',
    'source',
    'sourced',
    'derived',
    'based',
    'origin',
    'contains',
    'containing',
    'including',
    'consist',
    'used',
    'includes',
    'other',
    'added',
    'made',
    'the',
    'a',
    'an',
  ].flatMap(norms),
);

/** Words that only name a part of the product in a section header: "Crust:", "Vitamins and Minerals:". */
const HEADER_WORDS = new Set(
  [
    'crust',
    'filling',
    'topping',
    'icing',
    'frosting',
    'cookie',
    'cake',
    'dough',
    'batter',
    'coating',
    'shell',
    'wafer',
    'base',
    'sauce',
    'dressing',
    'inclusion',
    'cracker',
    'bread',
    'bun',
    'roll',
    'swirl',
    'ribbon',
    'layer',
    'center',
    'marinade',
    'rub',
    'mix',
    'crumb',
    'streusel',
    'pie',
    'bar',
    'candy',
    'piece',
    'vitamin',
    'mineral',
    'breaded',
    'ingredient',
    'component',
  ].flatMap(norms),
);

/**
 * Whether a section header names a part of the product, by its last word: "Vanilla Sandwich
 * Cookie:", "Filling:" and "Vitamins and Minerals:" do. "Salt Mystery:" doesn't, and nor does
 * "Filling Mystery:", which names a kind of mystery.
 */
export function namesProductPart(header: string): boolean {
  const last = tokenize(header).at(-1);
  return last !== undefined && HEADER_WORDS.has(last.norm);
}

/**
 * Names that never describe the ingredient after them, nor are described by the one before, so two
 * of them in a row are two ingredients with a comma missing: "salt enzymes". On 49,000 of our
 * lists, each pair of these is far more often printed with the comma. "Garlic salt", "salt
 * caramel", "rennet casein" and "yeast extract" are why most names aren't here.
 */
const STANDS_ALONE = new Set(
  [
    'salt',
    'sea salt',
    'enzymes',
    'microbial enzymes',
    'cheese cultures',
    'sugar',
    'dextrose',
    'maltodextrin',
    'corn syrup',
    'high fructose corn syrup',
    'citric acid',
    'lactic acid',
    'ascorbic acid',
    'niacin',
    'riboflavin',
    'folic acid',
    'reduced iron',
    'thiamine mononitrate',
    'thiamin mononitrate',
    'baking soda',
    'lecithin',
    'mono and diglycerides',
    'xanthan gum',
    'guar gum',
    'carrageenan',
    'spices',
    'annatto',
    'natural flavors',
    'artificial flavors',
  ].map(phraseKey),
);

/** Complete before another, but not after it: "salt water" and "corn sugar vinegar" are one thing. */
const COMPLETE_BEFORE = new Set([...STANDS_ALONE, ...['water', 'vinegar'].map(phraseKey)]);

/** Complete after another, but not before it: "rennet enzymes" are one thing. */
const COMPLETE_AFTER = new Set([
  ...STANDS_ALONE,
  ...['rennet', 'microbial rennet', 'vegetable rennet'].map(phraseKey),
]);

// --- One ingredient ---

/** Where a comma is missing in a name: before the `match`th ingredient, at this place in the text. */
interface LostComma {
  match: number;
  at: number;
}

function matchItems(nodes: ParsedIngredient[], index: MatchIndex): MatchedIngredient[] {
  return nodes.flatMap((n) => {
    const { item, lost } = matchNode(n, index);
    return splitItem(item, lost);
  });
}

/**
 * "Salt enzymes (non-animal)" as the two ingredients it is. A source in parentheses goes with the
 * last one, as it does when the comma is there.
 */
function splitItem(item: MatchedIngredient, lost: LostComma[]): MatchedIngredient[] {
  if (lost.length === 0) return [item];
  const starts = [{ match: 0, at: 0 }, ...lost];
  return starts.map((start, k) => {
    const next = starts[k + 1];
    const part = {
      text: item.text.slice(start.at, next?.at).trim(),
      matches: item.matches.slice(start.match, next?.match),
    };
    return next
      ? {
          ...part,
          status: 'matched',
          unrecognized: [],
          warnings: [],
          children: [],
          childrenAreAlternatives: false,
        }
      : { ...item, ...part };
  });
}

function matchNode(
  node: ParsedIngredient,
  index: MatchIndex,
): { item: MatchedIngredient; lost: LostComma[] } {
  const read = node.children.map((c) => matchNode(c, index));
  const children = read.map((r) => r.item);
  let analysis = analyze(node.text, index, node.section ? HEADER_WORDS : undefined);

  // A single plain parenthetical can complete a longer spelling: "sugar (beet)" is beet sugar.
  // A section header's children are a list, not parentheticals.
  const only = node.children.length === 1 && !node.section ? node.children[0] : undefined;
  if (only && only.children.length === 0 && !node.childrenAreAlternatives) {
    const combined = analyze(`${node.text} ${only.text}`, index);
    const boundary = analysis.tokens.length;
    if (combined.matches.some((m) => m.start < boundary && m.end > boundary)) {
      analysis = combined;
      children[0] = describing(only);
    }
  }

  // Plain parentheticals that only describe the parent: "lecithin (soy)", "enzymes (microbial)".
  // Only when every parenthetical describes it: in "soy sauce (water, wheat, soybeans, salt)" the
  // wheat and soybeans are sub-ingredients. Options split from the name itself ("soy and/or
  // sunflower lecithin") are left alone.
  const leaves = node.children.map((child, k) =>
    child.children.length === 0 && children[k]!.status !== 'qualifier'
      ? analyze(child.text, index)
      : undefined,
  );
  const allDescribe = leaves.every((a, k) =>
    a ? onlyQualifiers(a, index) !== undefined : children[k]!.status === 'qualifier',
  );
  if (allDescribe && !node.optionsInName && !node.section) {
    const described = leaves.flatMap((a) =>
      a
        ? [
            {
              qualifiers: onlyQualifiers(a, index)!,
              joined: a.pieces.some((p) => p.kind === 'connector'),
            },
          ]
        : [],
    );
    const single = described.length === 1 ? described[0] : undefined;
    const all = described.flatMap((d) => d.qualifiers);
    const groups =
      single && !single.joined
        ? // "lecithin (organic soy)": each qualifier applies.
          all.map((q) => groupOf([q]))
        : // "lecithin (soy, sunflower)": it's one of them.
          all.length > 0
          ? [groupOf(all)]
          : [];
    // With several ingredients in the name, "(soy)" could be a sub-ingredient of any of them.
    const namesNothing = leaves.every((a) => !a || a.matches.length === 0);
    const target =
      analysis.matches.length === 1
        ? analysis.matches[0]
        : namesNothing && !node.continuesAfterBrackets
          ? lastNamed(analysis, groups, index)
          : undefined;
    if (target) {
      target.groups.push(...groups);
      leaves.forEach((a, k) => {
        if (a) children[k] = describing(node.children[k]!);
      });
    }
  }

  const warnings: string[] = [];
  const unrecognized = unrecognizedWords(analysis);
  const matches = analysis.matches.map((m) =>
    finish(m, analysis.tokens, index, warnings, unrecognized),
  );
  const status: MatchStatus =
    matches.length > 0
      ? unrecognized.length > 0
        ? 'partial'
        : 'matched'
      : node.section && unrecognized.length === 0
        ? 'section'
        : 'unknown';
  const item: MatchedIngredient = {
    text: node.text,
    ...(node.purpose !== undefined && { purpose: node.purpose }),
    ...(node.section && { section: true }),
    status,
    matches,
    unrecognized,
    warnings,
    // Options stay whole: two ingredients that are one option mustn't become two options.
    children: node.childrenAreAlternatives
      ? children
      : children.flatMap((c, k) => splitItem(c, c === read[k]!.item ? read[k]!.lost : [])),
    childrenAreAlternatives: node.childrenAreAlternatives,
    ...(node.optionsInName && { optionsInName: true }),
  };
  // Only a name read in full, without a list of its own, which could be about any of them. So
  // splitting it never changes the answer.
  const simple =
    status === 'matched' &&
    warnings.length === 0 &&
    !node.section &&
    !node.optionsInName &&
    !node.continuesAfterBrackets &&
    children.every((c) => c.status === 'qualifier');
  return { item, lost: simple ? lostCommas(node.text, analysis) : [] };
}

/** The places in a name where a comma is missing between two complete names, with only a space. */
function lostCommas(text: string, a: Analysis): LostComma[] {
  if (a.matches.length < 2) return [];
  const lost: LostComma[] = [];
  a.pieces.forEach((piece, k) => {
    if (piece.kind !== 'match') return;
    // "Salt microbial enzymes": a word that describes this one starts it.
    let first = k;
    while (describesNext(a.pieces[first - 1])) first--;
    const before = a.pieces[first - 1];
    const after = a.pieces[k + 1];
    if (
      before?.kind !== 'match' ||
      before.phrase.ingredient === piece.phrase.ingredient ||
      !COMPLETE_BEFORE.has(before.phrase.tokens.join(' ')) ||
      !COMPLETE_AFTER.has(piece.phrase.tokens.join(' ')) ||
      // "Salt spice blend": what follows may make it another name.
      (after && after.kind !== 'match' && !describesNext(after))
    ) {
      return;
    }
    const at = startsAfterSpace(text, a.tokens, a.pieces[first]!.start);
    if (at !== undefined) lost.push({ match: a.matches.indexOf(piece), at });
  });
  return lost;
}

function describesNext(piece: Piece | undefined): boolean {
  return piece?.kind === 'qualifier' && piece.direction === 'forward';
}

/** Where a word starts in the text, if only a space comes before it. */
function startsAfterSpace(text: string, tokens: Token[], word: number): number | undefined {
  let end = 0;
  for (let i = 0; i <= word; i++) {
    const raw = tokens[i]!.raw;
    const at = text.indexOf(raw, end);
    // A word the tokenizer rewrote, such as one with an accent.
    if (at < 0) return undefined;
    if (i === word) return /^\s+$/.test(text.slice(end, at)) ? at : undefined;
    end = at + raw.length;
  }
  return undefined;
}

/**
 * The ingredient that a parenthetical describes when the name has several, because a comma is
 * missing: in "salt enzymes (non-animal)" it's the enzymes, the one right before it. Only when each qualifier says something about where that one comes from. Otherwise it
 * could be about another ingredient in the name, and the parenthetical stays unrecognized.
 */
function lastNamed(a: Analysis, groups: Group[], index: MatchIndex): MatchPiece | undefined {
  const last = a.pieces.filter(notNeutral).at(-1);
  if (last?.kind !== 'match' || groups.length === 0) return undefined;
  const entry = last.phrase.ingredient;
  const may = entry.mayComeFrom ?? [];
  const settlesSomething = (group: Group) => {
    const { members, allowed, contradicts } = readGroup(group, entry, may, index);
    return members.length === group.ids.length && !contradicts && allowed.length < may.length;
  };
  return groups.every(settlesSomething) ? last : undefined;
}

function describing(node: ParsedIngredient): MatchedIngredient {
  return {
    text: node.text,
    ...(node.purpose !== undefined && { purpose: node.purpose }),
    status: 'qualifier',
    matches: [],
    unrecognized: [],
    warnings: [],
    children: [],
    childrenAreAlternatives: false,
  };
}

// --- Words in one name ---

/** Qualifiers that apply together. Several ids mean "one of these": "soy and/or sunflower". */
interface Group {
  ids: string[];
  texts: string[];
}

interface MatchPiece {
  kind: 'match';
  start: number;
  end: number;
  phrase: AliasPhrase;
  groups: Group[];
}

interface QualifierPiece {
  kind: 'qualifier';
  start: number;
  end: number;
  qualifier: Qualifier;
  text: string;
  group?: Group;
  direction?: 'forward' | 'backward';
}

interface OtherPiece {
  kind: 'neutral' | 'connector' | 'unknown';
  start: number;
  end: number;
}

type Piece = MatchPiece | QualifierPiece | OtherPiece;

interface Analysis {
  tokens: Token[];
  /** Every word, in order, as matches, qualifiers, and other words. */
  pieces: Piece[];
  matches: MatchPiece[];
  /** Qualifiers that couldn't be attached to an ingredient in this name. */
  loose: QualifierPiece[];
}

function analyze(text: string, index: MatchIndex, neutral?: Set<string>): Analysis {
  let tokens = tokenize(text);
  // "(471)" on its own is E471, and "(508 & 412)" is E508 and E412.
  const numbers = tokens.filter((t) => isBareENumber(t.norm));
  if (numbers.length > 0 && numbers.length === tokens.filter((t) => t.norm !== 'and').length) {
    tokens = tokens.map((t) => (isBareENumber(t.norm) ? { norm: `e${t.norm}`, raw: t.raw } : t));
  }

  // Ingredient spellings first, longest first, then fewest skipped words, then leftmost. A longer
  // descriptor phrase wins over a spelling inside it: "flavor enhancer" isn't a flavor.
  const owner: (MatchPiece | OtherPiece | undefined)[] = tokens.map(() => undefined);
  const candidates = [
    ...findAliases(tokens, index),
    ...findDescriptorPhrases(tokens, index).map((d) => ({ ...d, phrase: undefined, inner: [] })),
  ].sort(
    (a, b) =>
      b.length - a.length ||
      Number(a.phrase === undefined) - Number(b.phrase === undefined) ||
      a.end - a.start - (b.end - b.start) ||
      a.start - b.start,
  );
  for (const c of candidates) {
    if (owner.slice(c.start, c.end).some((o) => o !== undefined)) continue;
    // In a section header, a spelling made only of words like "sauce" or "minerals" names a part of
    // the product. "Soy Sauce:" still names soy sauce.
    if (c.phrase && neutral && tokens.slice(c.start, c.end).every((t) => neutral.has(t.norm))) {
      continue;
    }
    if (!c.phrase) {
      owner.fill({ kind: 'neutral', start: c.start, end: c.end }, c.start, c.end);
      continue;
    }
    const piece: MatchPiece = {
      kind: 'match',
      start: c.start,
      end: c.end,
      phrase: c.phrase,
      groups: c.inner.map((i) => ({
        ids: [index.innerQualifiers.get(tokens[i]!.norm)!.id],
        texts: [tokens[i]!.raw],
      })),
    };
    owner.fill(piece, c.start, c.end);
  }

  // Then qualifiers, descriptors, and the remaining words.
  const pieces: Piece[] = [];
  for (let i = 0; i < tokens.length;) {
    const owned = owner[i];
    if (owned) {
      pieces.push(owned);
      i = owned.end;
      continue;
    }
    const word = (index.words.get(tokens[i]!.norm) ?? []).find((w) =>
      w.tokens.every((t, k) => tokens[i + k]?.norm === t && owner[i + k] === undefined),
    );
    if (word) {
      const end = i + word.tokens.length;
      pieces.push(
        word.qualifier
          ? {
              kind: 'qualifier',
              start: i,
              end,
              qualifier: word.qualifier,
              text: rawText(tokens, i, end),
            }
          : { kind: 'neutral', start: i, end },
      );
      i = end;
      continue;
    }
    const norm = tokens[i]!.norm;
    // A stray number, like the 10 in "cherry juice 10%", says nothing about the source.
    const kind = CONNECTORS.has(norm)
      ? 'connector'
      : LINKING_WORDS.has(norm) || neutral?.has(norm) || /^\d+$/.test(norm)
        ? 'neutral'
        : 'unknown';
    pieces.push({ kind, start: i, end: i + 1 });
    i++;
  }

  demoteDualWords(pieces, tokens, index);
  attachQualifiers(splitClauses(pieces));
  const matches = pieces.filter((p): p is MatchPiece => p.kind === 'match');
  const loose = pieces.filter((p): p is QualifierPiece => p.kind === 'qualifier' && !p.group);
  return { tokens, pieces, matches, loose };
}

/**
 * A spelling that is also a qualifier word acts as a qualifier when it sits right before an
 * ingredient ("corn maltodextrin", "soy lecithin") or follows "from" ("lecithin from soy"), and
 * that ingredient has sources it could narrow. Otherwise it's an ingredient of its own ("corn",
 * "soybean oil", "coconut water", and "soybean oil sugar", where a comma went missing).
 */
function demoteDualWords(pieces: Piece[], tokens: Token[], index: MatchIndex): void {
  pieces.forEach((piece, k) => {
    if (piece.kind !== 'match') return;
    const qualifier = index.dual.get(piece.phrase.tokens.join(' '));
    if (!qualifier) return;
    const before = pieces[k - 1];
    const afterFrom = before?.kind === 'neutral' && tokens[before.start]?.norm === 'from';
    const target =
      nextMatch(pieces.slice(k + 1), false) ??
      (afterFrom ? nextMatch(pieces.slice(0, k - 1).reverse()) : undefined);
    const entry = target?.phrase.ingredient;
    if (!entry?.mayComeFrom?.length || !appliesTo(qualifier, entry)) return;
    if ((entry.alwaysContains ?? []).some((c) => !allows(qualifier, c))) return;
    pieces[k] = {
      kind: 'qualifier',
      start: piece.start,
      end: piece.end,
      qualifier,
      text: rawText(tokens, piece.start, piece.end),
    };
  });
}

/** The first ingredient in `pieces`, if only qualifiers (and neutral words) come before it. */
function nextMatch(pieces: Piece[], acrossNeutral = true): MatchPiece | undefined {
  for (const p of pieces) {
    if (p.kind === 'match') return p;
    if (p.kind === 'qualifier' || (acrossNeutral && p.kind === 'neutral')) continue;
    return undefined;
  }
  return undefined;
}

/** The qualifiers in a name with no ingredient of its own, like "soy" or "vegetable source". */
function onlyQualifiers(a: Analysis, index: MatchIndex): QualifierPiece[] | undefined {
  if (a.pieces.length === 0 || a.pieces.some((p) => p.kind === 'unknown')) return undefined;
  const qualifiers: QualifierPiece[] = [];
  for (const p of a.pieces) {
    if (p.kind === 'qualifier') qualifiers.push(p);
    if (p.kind !== 'match') continue;
    const qualifier = index.dual.get(p.phrase.tokens.join(' '));
    if (!qualifier) return undefined;
    qualifiers.push({
      kind: 'qualifier',
      start: p.start,
      end: p.end,
      qualifier,
      text: rawText(a.tokens, p.start, p.end),
    });
  }
  return qualifiers;
}

function findAliases(tokens: Token[], index: MatchIndex) {
  const found: {
    start: number;
    end: number;
    phrase: AliasPhrase;
    inner: number[];
    length: number;
  }[] = [];
  tokens.forEach((token, start) => {
    for (const phrase of index.aliases.get(token.norm) ?? []) {
      const inner: number[] = [];
      let end = start + 1;
      let ok = true;
      for (const want of phrase.tokens.slice(1)) {
        while (
          end < tokens.length &&
          tokens[end]!.norm !== want &&
          index.innerQualifiers.has(tokens[end]!.norm)
        ) {
          inner.push(end++);
        }
        if (tokens[end]?.norm !== want) {
          ok = false;
          break;
        }
        end++;
      }
      if (ok) found.push({ start, end, phrase, inner, length: phrase.tokens.length });
    }
  });
  return found;
}

/** Descriptor phrases of two or more words, which outrank a shorter spelling inside them. */
function findDescriptorPhrases(tokens: Token[], index: MatchIndex) {
  const found: { start: number; end: number; length: number }[] = [];
  tokens.forEach((token, start) => {
    for (const w of index.words.get(token.norm) ?? []) {
      if (w.qualifier || w.tokens.length < 2) continue;
      if (w.tokens.every((t, k) => tokens[start + k]?.norm === t)) {
        found.push({ start, end: start + w.tokens.length, length: w.tokens.length });
      }
    }
  });
  return found;
}

/** The runs of words between connectors ("and", "or", "with"). */
function splitClauses(pieces: Piece[]): Piece[][] {
  const clauses: Piece[][] = [];
  let current: Piece[] = [];
  for (const p of pieces) {
    if (p.kind !== 'connector') current.push(p);
    else if (current.length > 0) {
      clauses.push(current);
      current = [];
    }
  }
  if (current.length > 0) clauses.push(current);
  return clauses;
}

/**
 * A qualifier describes the next ingredient in its clause ("soy lecithin"), or else the previous
 * one ("lecithin from soy"). It never reaches past an unrecognized word. A clause of qualifiers
 * alone shares the neighboring clause's qualifier: "soy and/or sunflower lecithin".
 */
function attachQualifiers(clauses: Piece[][]): void {
  for (const clause of clauses) {
    clause.forEach((piece, k) => {
      if (piece.kind !== 'qualifier') return;
      const forward = nearestMatch(clause.slice(k + 1));
      const backward = forward ? undefined : nearestMatch(clause.slice(0, k).reverse());
      const target = forward ?? backward;
      if (!target) return;
      piece.group = groupOf([piece]);
      piece.direction = forward ? 'forward' : 'backward';
      target.groups.push(piece.group);
    });
  }

  const onlyQualifiers = (clause: Piece[]) =>
    clause.some((p) => p.kind === 'qualifier') &&
    clause.every((p) => p.kind === 'neutral' || (p.kind === 'qualifier' && !p.group));
  const share = (clause: Piece[], lead: Piece | undefined, direction: 'forward' | 'backward') => {
    if (lead?.kind !== 'qualifier' || !lead.group || lead.direction !== direction) return;
    const shared = clause.filter((p): p is QualifierPiece => p.kind === 'qualifier');
    const ids = shared.map((p) => p.qualifier.id);
    const texts = shared.map((p) => p.text);
    // Keep the label's word order.
    if (direction === 'forward') {
      lead.group.ids.unshift(...ids);
      lead.group.texts.unshift(...texts);
    } else {
      lead.group.ids.push(...ids);
      lead.group.texts.push(...texts);
    }
    for (const p of shared) {
      p.group = lead.group;
      p.direction = direction;
    }
  };
  for (let c = clauses.length - 2; c >= 0; c--) {
    const clause = clauses[c]!;
    if (onlyQualifiers(clause)) share(clause, clauses[c + 1]!.find(notNeutral), 'forward');
  }
  for (let c = 1; c < clauses.length; c++) {
    const clause = clauses[c]!;
    if (onlyQualifiers(clause)) {
      share(clause, [...clauses[c - 1]!].reverse().find(notNeutral), 'backward');
    }
  }
}

function nearestMatch(pieces: Piece[]): MatchPiece | undefined {
  for (const p of pieces) {
    if (p.kind === 'match') return p;
    if (p.kind === 'unknown') return undefined;
  }
  return undefined;
}

function notNeutral(p: Piece): boolean {
  return p.kind !== 'neutral';
}

function groupOf(qualifiers: QualifierPiece[]): Group {
  return { ids: qualifiers.map((q) => q.qualifier.id), texts: qualifiers.map((q) => q.text) };
}

/** Unknown words, plus qualifiers left over in a name that did match, joined where adjacent. */
function unrecognizedWords(a: Analysis): string[] {
  const spans: Piece[] = a.pieces.filter((p) => p.kind === 'unknown');
  if (a.matches.length > 0) spans.push(...a.loose);
  spans.sort((x, y) => x.start - y.start);
  const words: string[] = [];
  let previousEnd = -1;
  for (const span of spans) {
    const text = rawText(a.tokens, span.start, span.end);
    if (span.start === previousEnd && words.length > 0) words[words.length - 1] += ` ${text}`;
    else words.push(text);
    previousEnd = span.end;
  }
  return words;
}

function rawText(tokens: Token[], start: number, end: number): string {
  return tokens
    .slice(start, end)
    .map((t) => t.raw)
    .join(' ');
}

// --- Qualifiers ---

/** `warnings` and `unrecognized` are the name's, and this adds to them. */
function finish(
  piece: MatchPiece,
  tokens: Token[],
  index: MatchIndex,
  warnings: string[],
  unrecognized: string[],
): IngredientMatch {
  const entry = piece.phrase.ingredient;
  const always = entry.alwaysContains ?? [];
  const every = entry.mayComeFrom ?? [];
  let may = every;
  const qualifiers: AppliedQualifier[] = [];
  /** What each group leaves on its own, and whether they can't all be true. */
  const alone: { qualifier: AppliedQualifier; allowed: string[] }[] = [];
  let disagree = false;

  for (const group of piece.groups) {
    const text = group.texts.join(' / ');
    const { members, allowed, contradicts } = readGroup(group, entry, every, index);
    const qualifier = { text, ids: [...new Set(group.ids)], narrowed: false };
    qualifiers.push(qualifier);
    if (contradicts) {
      // Ignoring "vegan" in "vegan butter" is safe. Ignoring "animal" in "microbial/animal enzymes"
      // would hide the one word that matters, so it counts as not read.
      if (members.some((q) => q.onlyFrom?.includes('slaughter'))) unrecognized.push(text);
      else warnings.push(`"${text}" contradicts ${entry.name}, so it was ignored`);
    } else if (members.length > 0 && every.length > 0) {
      const left = may.filter((c) => allowed.includes(c));
      qualifier.narrowed = left.length < may.length;
      alone.push({ qualifier, allowed });
      if (left.length > 0) may = left;
      else disagree = true;
    }
  }
  if (disagree) {
    // "enzymes (microbial/animal)": they can't all be true, so it's one of them.
    may = every.filter((c) => alone.some((a) => a.allowed.includes(c)));
    for (const a of alone) a.qualifier.narrowed = may.length < every.length;
  }

  return {
    ingredientId: entry.id,
    alias: piece.phrase.alias,
    text: rawText(tokens, piece.start, piece.end),
    alwaysContains: [...always],
    mayComeFrom: [...may],
    qualifiers,
  };
}

/** What qualifiers say about an ingredient that could come from `may`. */
function readGroup(
  group: Group,
  entry: Ingredient,
  may: readonly string[],
  index: MatchIndex,
): { members: Qualifier[]; allowed: string[]; contradicts: boolean } {
  const members = group.ids
    .map((id) => index.qualifiers.get(id)!)
    .filter((q) => appliesTo(q, entry));
  const allowed = may.filter((c) => members.some((q) => allows(q, c)));
  // "pea milk": a qualifier that rules out what the ingredient always is, or every source it may
  // have, means the spelling matched the wrong thing. It changes nothing.
  const contradicts =
    members.some((q) => (entry.alwaysContains ?? []).some((c) => !allows(q, c))) ||
    (members.length > 0 && may.length > 0 && allowed.length === 0);
  return { members, allowed, contradicts };
}

function appliesTo(q: Qualifier, entry: Ingredient): boolean {
  return !entry.mixture && (!q.appliesTo || q.appliesTo.includes(entry.id));
}

function allows(q: Qualifier, category: string): boolean {
  return (!q.onlyFrom || q.onlyFrom.includes(category)) && !q.notFrom?.includes(category);
}
