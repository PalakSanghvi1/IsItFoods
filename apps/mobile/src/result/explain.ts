/**
 * Turns the rules engine's verdict for one diet into what the result screen shows: the headline,
 * the "Why" list, what would settle it, the highlighted ingredient list, and the email to the
 * brand. Every sentence is a fixed template filled with the ingredient database's own text, never
 * generated prose (CLAUDE.md, rule 4). Plain TypeScript with no React Native imports, so the tests
 * run it in Node.
 */
import {
  VERDICTS,
  type CategoryRef,
  type Diet,
  type DietVerdict,
  type EntryReason,
  type IngredientVerdict,
  type KnowledgeBase,
  type Override,
  type Reason,
  type Verdict,
} from '@isitfoods/engine';

/** One ingredient in the "Why" list, as printed on the label, and what decided it. */
export interface WhyItem {
  /** The ingredient as printed, made readable: "Onion powder". */
  name: string;
  /** What it's part of, when it's a sub-ingredient: "cheese" for the enzymes in a cheese. */
  partOf?: string;
  verdict: Verdict;
  /** The ingredient database entries that decided it. */
  entries: EntryReason[];
  /** Words in it that aren't in the ingredient database. */
  unrecognized: string[];
}

/**
 * The ingredients behind the verdict, worst first: everything that isn't a plain Yes, and anything
 * the shopper's own override allowed, since the result has to say when an override was used.
 */
export function whyItems(verdict: DietVerdict): WhyItem[] {
  const items: WhyItem[] = [];
  for (const node of verdict.ingredients) collect(node, undefined, items);
  // Stable, so items at the same verdict keep the label's order.
  return items.sort((a, b) => severity(b.verdict) - severity(a.verdict));
}

function collect(node: IngredientVerdict, partOf: string | undefined, out: WhyItem[]) {
  const name = readable(node.text);
  if (node.childrenAreAlternatives) {
    // "Lard and/or soybean oil": the options decide together, so they're one item.
    if (node.verdict !== 'yes') {
      const options = [node, ...node.children];
      out.push({
        name,
        ...(partOf !== undefined && { partOf }),
        verdict: node.verdict,
        entries: options.flatMap((n) => decidingEntries(n.reasons)),
        unrecognized: options.flatMap((n) => unrecognizedWords(n.reasons)),
      });
    }
    return;
  }
  const entries = decidingEntries(node.reasons);
  const unrecognized = unrecognizedWords(node.reasons);
  if (entries.length > 0 || unrecognized.length > 0) {
    out.push({
      name,
      ...(partOf !== undefined && { partOf }),
      verdict: node.verdict,
      entries,
      unrecognized,
    });
  }
  for (const child of node.children) collect(child, name.toLowerCase(), out);
}

/** Entries that count against the ingredient, or that the shopper's override decided. */
function decidingEntries(reasons: Reason[]): EntryReason[] {
  return reasons.filter(isEntry).filter((r) => r.verdict !== 'yes' || r.kind === 'override');
}

function unrecognizedWords(reasons: Reason[]): string[] {
  return reasons.flatMap((r) => (r.kind === 'unrecognized' ? r.words : []));
}

function isEntry(reason: Reason): reason is EntryReason {
  return (
    reason.kind === 'contains' ||
    reason.kind === 'may_come_from' ||
    reason.kind === 'fits' ||
    reason.kind === 'override'
  );
}

/** No is the most severe, then Incomplete, then Can't confirm, then Yes. */
function severity(verdict: Verdict): number {
  return VERDICTS.indexOf(verdict);
}

/** One line on why an item got its verdict, from the database's category names and hints. */
export function itemReason(item: WhyItem): string {
  const sentences = item.entries.map(entrySentence).filter((s) => s !== '');
  if (item.unrecognized.length > 0) {
    sentences.push(`Not in our ingredient database yet: ${item.unrecognized.join(', ')}.`);
  }
  return [...new Set(sentences)].join(' ');
}

function entrySentence(entry: EntryReason): string {
  switch (entry.kind) {
    case 'contains':
      return `Contains ${joinLabels(entry.categories, 'and')}.`;
    case 'may_come_from': {
      if (entry.verdict === 'no') {
        return `Every source it could come from is one you avoid: ${joinLabels(entry.categories, 'or')}.`;
      }
      const usually = entry.ingredient.typicalSourceUs;
      return `Could come from ${joinLabels(entry.categories, 'or')}.${usually ? ` ${asSentence(usually)}` : ''}`;
    }
    case 'override':
      return entry.override === 'avoid'
        ? 'You chose to always avoid it.'
        : 'Allowed by your override.';
    case 'fits':
      return '';
  }
}

export interface Headline {
  title: string;
  summary: string;
  /** For a No that also has open questions: those don't matter, and this says so. */
  alsoUncertain?: string;
}

/** The verdict card's title and summary for one diet. */
export function headline(
  verdict: Verdict,
  items: WhyItem[],
  diet: Diet,
  /** The diet verdict's own reasons, for what isn't about one ingredient. */
  reasons: readonly Reason[] = [],
): Headline {
  const adjective = dietAdjective(diet);
  const at = (v: Verdict) => items.filter((i) => i.verdict === v);
  switch (verdict) {
    case 'yes': {
      const allowed = at('yes').map((i) => i.name.toLowerCase());
      return {
        title: `Fits your ${adjective} diet`,
        summary:
          allowed.length > 0
            ? `Every ingredient fits your settings. Your override allowed ${joinWords(allowed, 'and')}.`
            : 'Every ingredient fits your settings.',
      };
    }
    case 'cant_confirm': {
      const n = at('cant_confirm').length;
      return {
        title: `Can’t confirm it’s ${adjective}`,
        summary: `${count(n, 'ingredient')} could come from something you avoid, and nothing on file settles ${n === 1 ? 'it' : 'them'}.`,
      };
    }
    case 'incomplete': {
      const n = at('incomplete').length;
      // The list's brackets don't balance: it may be cut short or misread, so it can't be Yes.
      const unclear = reasons.some((r) => r.kind === 'unclear_structure');
      const misread =
        'The list’s brackets don’t match up, so part of it may be missing or misread.';
      if (unclear && n === 0) {
        return {
          title: 'Can’t check every ingredient',
          summary: `${misread} Check it against the package.`,
        };
      }
      return {
        title: 'Can’t check every ingredient',
        summary:
          `${count(n, 'ingredient')} ${n === 1 ? 'isn’t' : 'aren’t'} in our ingredient database yet, so we can’t say.` +
          (unclear ? ` ${misread}` : ''),
      };
    }
    case 'no': {
      const names = at('no').map((i) => i.name.toLowerCase());
      const uncertain = items.some(
        (i) => i.verdict === 'cant_confirm' || i.verdict === 'incomplete',
      );
      return {
        title: `Not ${adjective}`,
        summary: `Contains ${joinWords(names, 'and')}.`,
        ...(uncertain && {
          alsoUncertain: `Even if the uncertain ingredients were settled, ${joinWords(names, 'and')} ${names.length === 1 ? 'rules' : 'rule'} this out.`,
        }),
      };
    }
  }
}

/**
 * What the verdict card counts under its title: the Why list's open items, as "3 things to check".
 * Only a Can't confirm or an Incomplete has one (the owner's choice, 2026-11-22): a No already
 * names what rules it out, and its open questions don't matter, and a Yes has nothing to check.
 * Null when there's nothing to count, such as a list whose only problem is its brackets: then the
 * summary says what to check.
 */
export function attentionCount(verdict: Verdict, items: WhyItem[]): string | null {
  if (verdict !== 'cant_confirm' && verdict !== 'incomplete') return null;
  // An item the shopper's override allowed is in the Why list, but there's nothing to check.
  const n = items.filter((i) => i.verdict !== 'yes').length;
  if (n === 0) return null;
  return `${n} ${n === 1 ? 'thing' : 'things'} to check`;
}

export interface SettleStep {
  /** The ingredient as printed. */
  name: string;
  /** The database's "how to resolve" text. */
  howToResolve: string;
}

/** What would settle each Can't confirm, from the database's "how to resolve" text. */
export function settleSteps(items: WhyItem[]): SettleStep[] {
  const steps: SettleStep[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (item.verdict !== 'cant_confirm') continue;
    for (const entry of item.entries) {
      const how = entry.ingredient.howToResolve;
      if (!how || seen.has(entry.ingredient.id)) continue;
      seen.add(entry.ingredient.id);
      steps.push({ name: item.name, howToResolve: how });
    }
  }
  return steps;
}

export interface EmailDraft {
  subject: string;
  body: string;
}

/**
 * The "Ask the brand" email: one question per ingredient that can't be confirmed, naming the
 * sources the shopper's diet rules out. The shopper sends it themselves.
 */
export function emailDraft(product: string, diet: Diet, items: WhyItem[]): EmailDraft | null {
  const questions = items
    .filter((i) => i.verdict === 'cant_confirm')
    .map((item) => {
      const categories = item.entries
        .filter((e) => e.kind === 'may_come_from')
        .flatMap((e) => e.categories);
      const unique = [...new Map(categories.map((c) => [c.id, c])).values()];
      const name = item.partOf
        ? `${item.name.toLowerCase()} in the ${item.partOf}`
        : item.name.toLowerCase();
      return unique.length > 0
        ? `What is the source of the ${name}? Could it include ${joinLabels(unique, 'or')}?`
        : `What is the source of the ${name}?`;
    });
  if (questions.length === 0) return null;
  return {
    subject: `Ingredients in ${product}`,
    body: [
      'Hi,',
      '',
      `I follow a ${dietAdjective(diet)} diet, and I’d like to know more about the ingredients in your ${product}. Could you tell me:`,
      ...questions.map((q, i) => `${i + 1}. ${q}`),
      '',
      'Thank you!',
    ].join('\n'),
  };
}

// --- The highlighted ingredient list ---

/** How a stretch of the ingredient list is marked: by its verdict, or settled by a verified rule. */
export type Mark = Verdict | 'verified';

export interface Segment {
  text: string;
  /** Unmarked text fits the diet. */
  mark?: Mark;
}

/**
 * The ingredient list as printed, split so each ingredient that decided the verdict can be
 * colored. Ingredients are found in the text in label order; one the parser tidied beyond
 * recognition is simply left unmarked.
 */
export function highlightLabel(text: string, verdict: DietVerdict): Segment[] {
  const display = tidy(text);
  const marks: { text: string; mark?: Mark }[] = [];
  for (const node of verdict.ingredients) collectMarks(node, marks);

  const segments: Segment[] = [];
  const plain = (s: string) => {
    if (s === '') return;
    const last = segments.at(-1);
    if (last && last.mark === undefined) last.text += s;
    else segments.push({ text: s });
  };
  let cursor = 0;
  for (const m of marks) {
    if (m.text === '') continue;
    let at = display.indexOf(m.text, cursor);
    if (at < 0) at = display.toLowerCase().indexOf(m.text.toLowerCase(), cursor);
    if (at < 0) continue;
    const end = at + m.text.length;
    if (m.mark) {
      plain(display.slice(cursor, at));
      segments.push({ text: display.slice(at, end), mark: m.mark });
    } else {
      plain(display.slice(cursor, end));
    }
    cursor = end;
  }
  plain(display.slice(cursor));
  return segments;
}

function collectMarks(node: IngredientVerdict, out: { text: string; mark?: Mark }[]) {
  const text = tidy(node.text);
  const lower = text.toLowerCase();
  if (
    node.childrenAreAlternatives &&
    node.children.length > 0 &&
    node.children.every((c) => lower.includes(tidy(c.text).toLowerCase()))
  ) {
    // The options are in the name itself, "lard and/or soybean oil", and decide it together.
    out.push({ text, ...markFor(node, node.verdict !== 'yes') });
    return;
  }
  // A parent is marked only for its own entries; its sub-ingredients are marked on their own.
  const own =
    node.children.length === 0 ||
    node.reasons.some((r) => (isEntry(r) && r.verdict !== 'yes') || r.kind === 'unrecognized');
  out.push({ text, ...markFor(node, own && node.verdict !== 'yes') });
  for (const child of node.children) collectMarks(child, out);
}

function markFor(node: IngredientVerdict, flagged: boolean): { mark?: Mark } {
  if (flagged) return { mark: node.verdict };
  if (node.verdict === 'yes' && node.matches.some((m) => (m.rules?.length ?? 0) > 0)) {
    return { mark: 'verified' };
  }
  return {};
}

// --- "May contain" warnings ---

/**
 * What the note after the ingredient list says about a label's "May contain" and shared-equipment
 * warnings. They never count toward a verdict (decided 2026-10-30). Labels also use "May contain"
 * for optional recipe ingredients ("May contain sugar or honey"), so it says "usually". The wording
 * is the owner's (2026-11-22).
 */
export const MAY_CONTAIN_NOTE =
  'Warnings like this are usually about shared equipment, not the recipe, so they don’t change the verdict.';

/**
 * A label's "May contain" items (the parsed label's `mayContain`), as printed but made readable for
 * the note: an item in capitals in lower case, a bracketed group that is the whole item opened up
 * ("May contain (wheat, milk, and soy)"), the "and" or "/or" left in front of an item dropped, and
 * each item once. The note lists them after "May contain:", so the label's "or" never becomes
 * "and".
 */
export function mayContainItems(items: readonly string[]): string[] {
  const shown: string[] = [];
  const seen = new Set<string>();
  for (const item of items.flatMap(openGroup)) {
    const text = tidy(item)
      .replace(/^(?:(?:and\s*)?\/\s*)?or\s+|^and\s+/i, '')
      .replace(/^[\s/]+|[\s.,;:]+$/g, '');
    if (text === '') continue;
    const readableText = /[a-z]/.test(text) ? text : text.toLowerCase();
    const key = readableText.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    shown.push(readableText);
  }
  return shown;
}

/** "(wheat, milk, egg)" as three items, when one bracketed group is the whole item. */
function openGroup(item: string): string[] {
  const text = tidy(item);
  if (!/^[([{]/.test(text) || closingIndex(text) !== text.length - 1) return [text];
  return splitTopLevel(text.slice(1, -1));
}

/** Where the bracket that opens the text closes, or -1. */
function closingIndex(text: string): number {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    if ('([{'.includes(text[i]!)) depth++;
    else if (')]}'.includes(text[i]!) && --depth === 0) return i;
  }
  return -1;
}

/** Splits at commas and semicolons outside brackets. */
function splitTopLevel(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth = Math.max(0, depth - 1);
    else if ((ch === ',' || ch === ';') && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

// --- One ingredient across the shopper's diets ---

export interface EntryInDiet {
  dietId: string;
  /** The diet as the app names it, e.g. "Jain · Standard". */
  name: string;
  verdict: Verdict;
  /** Settings that are on and rule out one of its sources. */
  settings: { id: string; label: string }[];
  /** Its sources the diet always rules out. */
  alwaysAvoided: string[];
  override?: Override;
}

/** How one ingredient database entry fares in this product, diet by diet. */
export function entryInProduct(
  ingredientId: string,
  judgements: { dietId: string; name: string; diet: Diet; verdict: DietVerdict }[],
  kb: KnowledgeBase,
): EntryInDiet[] {
  const labels = new Map(kb.categories.map((c) => [c.id, c.label]));
  const result: EntryInDiet[] = [];
  for (const j of judgements) {
    const matches = allNodes(j.verdict.ingredients)
      .flatMap((n) => n.matches)
      .filter((m) => m.ingredientId === ingredientId);
    if (matches.length === 0) continue;
    const ruledOut = new Set(matches.flatMap((m) => [...m.excludedAlways, ...m.excludedMaybe]));
    const settings = new Map<string, string>();
    const alwaysAvoided: string[] = [];
    for (const e of j.verdict.excluded) {
      if (!ruledOut.has(e.category)) continue;
      if (e.by === 'setting' && e.setting) {
        const label = j.diet.settings.find((s) => s.id === e.setting)?.label ?? e.setting;
        settings.set(e.setting, label);
      } else if (e.by === 'diet') {
        alwaysAvoided.push(labels.get(e.category) ?? e.category);
      }
    }
    const override = matches.find((m) => m.override)?.override;
    result.push({
      dietId: j.dietId,
      name: j.name,
      verdict: matches.map((m) => m.verdict).reduce((a, b) => (severity(b) > severity(a) ? b : a)),
      settings: [...settings].map(([id, label]) => ({ id, label })),
      alwaysAvoided,
      ...(override && { override }),
    });
  }
  return result;
}

function allNodes(nodes: IngredientVerdict[]): IngredientVerdict[] {
  return nodes.flatMap((n) => [n, ...allNodes(n.children)]);
}

// --- Wording helpers ---

/** "vegetarian", "vegan", or "Jain", which is a proper noun. */
export function dietAdjective(diet: Diet): string {
  return PROPER_NOUNS.has(diet.label) ? diet.label : diet.label.toLowerCase();
}

const PROPER_NOUNS = new Set(['Jain']);

/**
 * An ingredient as printed, made readable: USDA lists are often in capitals, so "ONION POWDER"
 * becomes "Onion powder". Mixed case is kept, with the first letter capitalized.
 */
export function readable(text: string): string {
  const tidied = tidy(text);
  const cased = /[a-z]/.test(tidied) ? tidied : tidied.toLowerCase();
  return cased.charAt(0).toUpperCase() + cased.slice(1);
}

/** Category names joined into a phrase. They can contain commas, so long lists use semicolons. */
function joinLabels(categories: CategoryRef[], word: 'and' | 'or'): string {
  return joinWords(
    categories.map((c) => c.label.charAt(0).toLowerCase() + c.label.slice(1)),
    word,
    true,
  );
}

function joinWords(words: string[], word: 'and' | 'or', semicolons = false): string {
  if (words.length < 3) return words.join(` ${word} `);
  const separator = semicolons ? '; ' : ', ';
  return `${words.slice(0, -1).join(separator)}${separator}${word} ${words.at(-1)}`;
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

function asSentence(text: string): string {
  const t = text.trim();
  const capitalized = t.charAt(0).toUpperCase() + t.slice(1);
  return /[.!?]$/.test(capitalized) ? capitalized : `${capitalized}.`;
}

function tidy(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}
