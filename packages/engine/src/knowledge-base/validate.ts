import type { KnowledgeBase } from './types';

/** Every problem found in the knowledge base, as readable messages. An empty list means it's valid. */
export function validateKnowledgeBase(kb: KnowledgeBase): string[] {
  const problems: string[] = [];

  const categoryIds = uniqueIds(kb.categories, 'category', problems);
  const checkCategories = (where: string, ids: readonly string[]) => {
    for (const id of ids) {
      if (!categoryIds.has(id)) problems.push(`${where}: unknown category "${id}"`);
    }
  };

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
  uniqueIds(kb.ingredients, 'ingredient', problems);
  const aliasOwner = new Map<string, string>();
  for (const ing of kb.ingredients) {
    const where = `ingredient ${ing.id}`;
    const always = ing.alwaysContains ?? [];
    const may = ing.mayComeFrom ?? [];

    if (!groupIds.has(ing.group)) problems.push(`${where}: unknown group "${ing.group}"`);
    if (ing.aliases.length === 0) problems.push(`${where}: no aliases`);
    for (const alias of ing.aliases) {
      if (alias !== alias.trim() || alias === '')
        problems.push(`${where}: badly spaced alias "${alias}"`);
      const key = alias.toLowerCase();
      const owner = aliasOwner.get(key);
      if (owner) problems.push(`alias "${alias}" is in both ${owner} and ${ing.id}`);
      else aliasOwner.set(key, ing.id);
    }

    checkCategories(where, [...always, ...may]);
    if (always.length === 0 && may.length === 0) problems.push(`${where}: no categories`);
    if (may.length === 1)
      problems.push(`${where}: a single "may come from" category should be "always contains"`);
    if (may.length > 0 && !ing.concern)
      problems.push(`${where}: ambiguous but has no concern level`);
    if (may.length > 0 && !ing.howToResolve)
      problems.push(`${where}: ambiguous but has no "how to resolve"`);
  }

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
