import { phraseKey } from '../matcher/normalize.ts';
import type { KnowledgeBase, Qualifier } from './types.ts';

/** Every problem found in the knowledge base, as readable messages. An empty list means it's valid. */
export function validateKnowledgeBase(kb: KnowledgeBase): string[] {
  const problems: string[] = [];

  const categoryIds = uniqueIds(kb.categories, 'category', problems);
  const checkCategories = (where: string, ids: readonly string[]) => {
    for (const id of ids) {
      if (!categoryIds.has(id)) problems.push(`${where}: unknown category "${id}"`);
    }
  };

  for (const c of kb.categories) {
    const where = `category ${c.id}`;
    if (c.asSource !== undefined) checkText(where, c.asSource, problems);
    if (c.wholeMixture !== undefined && typeof c.wholeMixture !== 'boolean')
      problems.push(`${where}: wholeMixture isn't true or false`);
    if (c.wholeMixture === true && c.asSource === undefined)
      problems.push(`${where}: wholeMixture, but no asSource`);
    if (c.asContained !== undefined) {
      checkText(where, c.asContained, problems);
      if (!kb.diets.every((d) => d.excluded.includes(c.id)))
        problems.push(`${where}: asContained, but a diet can allow it`);
    }
    for (const exceptions of [c.notIn, c.without]) {
      const byCategory = textsByKey(where, exceptions, problems);
      checkCategories(where, Object.keys(byCategory));
      if (c.id in byCategory) problems.push(`${where}: takes something out of itself`);
      for (const texts of Object.values(byCategory)) {
        if (!Array.isArray(texts) || texts.length === 0) {
          problems.push(`${where}: not a list of words: ${JSON.stringify(texts)}`);
        } else for (const text of texts) checkText(where, text, problems);
      }
    }
  }

  uniqueIds(kb.diets, 'diet', problems);
  for (const diet of kb.diets) {
    if (diet.presets.length === 0) problems.push(`diet ${diet.id}: no presets`);
    checkCategories(`diet ${diet.id}`, diet.excluded);
    uniqueIds(diet.settings, `diet ${diet.id} setting`, problems);
    for (const setting of diet.settings) {
      const where = `diet ${diet.id} setting ${setting.id}`;
      checkCategories(where, setting.categories);
      for (const c of setting.categories) {
        if (diet.excluded.includes(c)) problems.push(`${where}: "${c}" is already always excluded`);
      }
      for (const preset of diet.presets) {
        if (typeof setting.defaults[preset] !== 'boolean') {
          problems.push(`${where}: no default for preset "${preset}"`);
        }
      }
      for (const preset of Object.keys(setting.defaults)) {
        if (!diet.presets.includes(preset)) problems.push(`${where}: unknown preset "${preset}"`);
      }
    }
  }

  const groupIds = uniqueIds(kb.groups, 'group', problems);
  const ingredientIds = uniqueIds(kb.ingredients, 'ingredient', problems);
  const aliasOwner = new Map<string, string>();
  for (const ing of kb.ingredients) {
    const where = `ingredient ${ing.id}`;
    const always = ing.alwaysContains ?? [];
    const may = ing.mayComeFrom ?? [];

    if (!groupIds.has(ing.group)) problems.push(`${where}: unknown group "${ing.group}"`);
    if (ing.aliases.length === 0) problems.push(`${where}: no aliases`);
    const listed = new Set<string>();
    for (const alias of ing.aliases) {
      if (alias !== alias.trim() || alias === '')
        problems.push(`${where}: badly spaced alias "${alias}"`);
      if (listed.has(alias.toLowerCase()))
        problems.push(`${where}: alias "${alias}" is listed twice`);
      listed.add(alias.toLowerCase());
      // Compared the way the matcher compares them, so "Spice" and "spices" are the same spelling.
      const key = phraseKey(alias);
      const owner = aliasOwner.get(key);
      if (owner && owner !== ing.id)
        problems.push(`alias "${alias}" is in both ${owner} and ${ing.id}`);
      else aliasOwner.set(key, ing.id);
    }

    checkCategories(where, [...always, ...may]);
    if (always.length === 0 && may.length === 0) problems.push(`${where}: no categories`);
    if (may.length === 1)
      problems.push(`${where}: a single "may come from" category should be "always contains"`);
    if (may.length > 0 && !ing.concern)
      problems.push(`${where}: ambiguous but has no concern level`);
    for (const [category, text] of Object.entries(textsByKey(where, ing.sourceAnswers, problems))) {
      if (!may.includes(category))
        problems.push(`${where}: an answer for "${category}", which it can't come from`);
      checkText(where, text, problems);
    }
    if (may.length > 0 && !ing.howToResolve)
      problems.push(`${where}: ambiguous but has no "how to resolve"`);
  }

  // A word must mean one thing to the matcher: an ingredient, a qualifier, or a descriptor. The
  // exception is a plant name that is also a qualifier ("corn" and "corn maltodextrin"), as long as
  // the ingredient fits what the qualifier allows.
  uniqueIds(kb.qualifiers, 'qualifier', problems);
  const ingredientById = new Map(kb.ingredients.map((i) => [i.id, i]));
  const wordOwner = new Map<string, string>();
  const checkWord = (word: string, owner: string, qualifier?: Qualifier) => {
    if (word !== word.trim() || word === '') problems.push(`${owner}: badly spaced word "${word}"`);
    const key = phraseKey(word);
    const alias = aliasOwner.get(key);
    const ing = alias ? ingredientById.get(alias) : undefined;
    const fits =
      ing &&
      qualifier &&
      !qualifier.appliesTo &&
      [...(ing.alwaysContains ?? []), ...(ing.mayComeFrom ?? [])].every(
        (c) =>
          (!qualifier.onlyFrom || qualifier.onlyFrom.includes(c)) &&
          !qualifier.notFrom?.includes(c),
      );
    if (alias && !fits) problems.push(`${owner}: "${word}" is also a spelling of ${alias}`);
    const other = wordOwner.get(key);
    if (other) problems.push(`"${word}" is in both ${other} and ${owner}`);
    else wordOwner.set(key, owner);
  };
  for (const q of kb.qualifiers) {
    const where = `qualifier ${q.id}`;
    if (q.words.length === 0) problems.push(`${where}: no words`);
    for (const word of q.words) checkWord(word, where, q);
    if (!q.onlyFrom && !q.notFrom) problems.push(`${where}: needs onlyFrom or notFrom`);
    checkCategories(where, [...(q.onlyFrom ?? []), ...(q.notFrom ?? [])]);
    for (const id of q.appliesTo ?? []) {
      if (!ingredientIds.has(id)) problems.push(`${where}: unknown ingredient "${id}"`);
    }
  }
  for (const word of kb.descriptors) checkWord(word, 'descriptors');

  return problems;
}

function uniqueIds(
  items: readonly { id: string }[],
  kind: string,
  problems: string[],
): Set<string> {
  const ids = new Set<string>();
  for (const { id } of items) {
    if (ids.has(id)) problems.push(`duplicate ${kind} id "${id}"`);
    ids.add(id);
  }
  return ids;
}

/** Words a shopper reads: text, and tidily spaced. A download may hold anything. */
function checkText(where: string, text: unknown, problems: string[]): void {
  if (typeof text !== 'string' || text === '' || text !== text.trim())
    problems.push(`${where}: badly spaced text ${JSON.stringify(text)}`);
}

/** The words by category, or none, with a problem, when they aren't an object. */
function textsByKey(where: string, value: unknown, problems: string[]): Record<string, unknown> {
  if (value === undefined) return {};
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  problems.push(`${where}: not words by category: ${JSON.stringify(value)}`);
  return {};
}
