import { knowledgeBase as bundledKnowledgeBase } from '../knowledge-base';
import type { Ingredient, KnowledgeBase, Qualifier } from '../knowledge-base/types';
import type { ParsedIngredient, ParsedLabel } from '../parser/parse-label';
import { isBareENumber, tokenize, type Token } from './normalize';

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
 */
export type MatchStatus = 'matched' | 'partial' | 'unknown' | 'qualifier';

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
  return { ...label, ingredients: label.ingredients.map((i) => matchNode(i, index)) };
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

  return {
    aliases,
    words,
    innerQualifiers,
    qualifiers: new Map(kb.qualifiers.map((q) => [q.id, q])),
  };
}

function norms(text: string): string[] {
  return tokenize(text).map((t) => t.norm);
}

/** Words that join two things. A qualifier never reaches across them. */
const CONNECTORS = new Set(['and', 'or', 'with', 'plus'].flatMap(norms));

/** Words that only link a qualifier to what it describes: "lecithin from soy", "vegetable source". */
const LINKING_WORDS = new Set(
  [
    'from',
    'of',
    'as',
    'source',
    'sourced',
    'derived',
    'based',
    'origin',
    'contains',
    'containing',
    'made',
    'the',
    'a',
    'an',
  ].flatMap(norms),
);

// --- One ingredient ---

function matchNode(node: ParsedIngredient, index: MatchIndex): MatchedIngredient {
  const children = node.children.map((c) => matchNode(c, index));
  let analysis = analyze(node.text, index);

  // A single plain parenthetical can complete a longer spelling: "sugar (beet)" is beet sugar.
  const only = node.children.length === 1 ? node.children[0] : undefined;
  if (only && only.children.length === 0 && !node.childrenAreAlternatives) {
    const combined = analyze(`${node.text} ${only.text}`, index);
    const boundary = analysis.tokens.length;
    if (combined.matches.some((m) => m.start < boundary && m.end > boundary)) {
      analysis = combined;
      children[0] = describing(only);
    }
  }

  // Plain parentheticals that only describe the parent: "lecithin (soy)", "enzymes (microbial)".
  // Options split from the name itself ("soy and/or sunflower lecithin") are left alone.
  const target = analysis.matches.at(-1);
  if (target && !optionsFromName(node)) {
    const described: { qualifiers: QualifierPiece[]; joined: boolean }[] = [];
    node.children.forEach((child, k) => {
      if (child.children.length > 0 || children[k]!.status === 'qualifier') return;
      const a = analyze(child.text, index);
      if (a.matches.length > 0 || a.pieces.length === 0) return;
      if (a.pieces.some((p) => p.kind === 'unknown')) return;
      children[k] = describing(child);
      described.push({ qualifiers: a.loose, joined: a.pieces.some((p) => p.kind === 'connector') });
    });
    const single = described.length === 1 ? described[0] : undefined;
    if (single && !single.joined) {
      // "lecithin (organic soy)": each qualifier applies.
      for (const q of single.qualifiers) target.groups.push(groupOf([q]));
    } else {
      // "lecithin (soy, sunflower)": it's one of them.
      const all = described.flatMap((d) => d.qualifiers);
      if (all.length > 0) target.groups.push(groupOf(all));
    }
  }

  const warnings: string[] = [];
  const matches = analysis.matches.map((m) => finish(m, analysis.tokens, index, warnings));
  const unrecognized = unrecognizedWords(analysis);
  return {
    text: node.text,
    ...(node.purpose !== undefined && { purpose: node.purpose }),
    status: matches.length === 0 ? 'unknown' : unrecognized.length > 0 ? 'partial' : 'matched',
    matches,
    unrecognized,
    warnings,
    children,
    childrenAreAlternatives: node.childrenAreAlternatives,
  };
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

function optionsFromName(node: ParsedIngredient): boolean {
  const name = node.text.toLowerCase();
  return (
    node.childrenAreAlternatives && node.children.every((c) => name.includes(c.text.toLowerCase()))
  );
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

function analyze(text: string, index: MatchIndex): Analysis {
  let tokens = tokenize(text);
  const first = tokens[0];
  // "(471)" on its own is E471.
  if (tokens.length === 1 && first && isBareENumber(first.norm)) {
    tokens = [{ norm: `e${first.norm}`, raw: first.raw }];
  }

  // Ingredient spellings first, longest first, then fewest skipped words, then leftmost.
  const owner: (MatchPiece | undefined)[] = tokens.map(() => undefined);
  const matches: MatchPiece[] = [];
  const candidates = findAliases(tokens, index).sort(
    (a, b) =>
      b.phrase.tokens.length - a.phrase.tokens.length ||
      a.end - a.start - (b.end - b.start) ||
      a.start - b.start,
  );
  for (const c of candidates) {
    if (owner.slice(c.start, c.end).some((o) => o !== undefined)) continue;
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
    matches.push(piece);
    owner.fill(piece, c.start, c.end);
  }
  matches.sort((a, b) => a.start - b.start);

  // Then qualifiers, descriptors, and the remaining words.
  const pieces: Piece[] = [];
  for (let i = 0; i < tokens.length;) {
    const match = owner[i];
    if (match) {
      pieces.push(match);
      i = match.end;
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
    const kind = CONNECTORS.has(norm)
      ? 'connector'
      : LINKING_WORDS.has(norm)
        ? 'neutral'
        : 'unknown';
    pieces.push({ kind, start: i, end: i + 1 });
    i++;
  }

  attachQualifiers(splitClauses(pieces));
  const loose = pieces.filter((p): p is QualifierPiece => p.kind === 'qualifier' && !p.group);
  return { tokens, pieces, matches, loose };
}

function findAliases(tokens: Token[], index: MatchIndex) {
  const found: { start: number; end: number; phrase: AliasPhrase; inner: number[] }[] = [];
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
      if (ok) found.push({ start, end, phrase, inner });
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

function finish(
  piece: MatchPiece,
  tokens: Token[],
  index: MatchIndex,
  warnings: string[],
): IngredientMatch {
  const entry = piece.phrase.ingredient;
  const always = entry.alwaysContains ?? [];
  let may = entry.mayComeFrom ?? [];
  const qualifiers: AppliedQualifier[] = [];

  for (const group of piece.groups) {
    const text = group.texts.join(' / ');
    const members = group.ids
      .map((id) => index.qualifiers.get(id)!)
      .filter((q) => appliesTo(q, entry));
    const allowed = may.filter((c) => members.some((q) => allows(q, c)));
    // "pea milk": a qualifier that rules out what the ingredient always is, or every source it may
    // have, means the spelling matched the wrong thing. It changes nothing.
    const contradicts =
      members.some((q) => always.some((c) => !allows(q, c))) ||
      (members.length > 0 && may.length > 0 && allowed.length === 0);
    let narrowed = false;
    if (contradicts) {
      warnings.push(`"${text}" contradicts ${entry.name}, so it was ignored`);
    } else if (members.length > 0 && may.length > 0) {
      narrowed = allowed.length < may.length;
      may = allowed;
    }
    qualifiers.push({ text, ids: [...new Set(group.ids)], narrowed });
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

function appliesTo(q: Qualifier, entry: Ingredient): boolean {
  return !entry.mixture && (!q.appliesTo || q.appliesTo.includes(entry.id));
}

function allows(q: Qualifier, category: string): boolean {
  return (!q.onlyFrom || q.onlyFrom.includes(category)) && !q.notFrom?.includes(category);
}
