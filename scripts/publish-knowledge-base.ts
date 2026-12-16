// Publishes the ingredient database to the linked Supabase project (build plan step 3.7), in one
// transaction:
// 1. checks the JSON in packages/engine/data with the engine's validator
// 2. loads it into the ingredient database tables (source_categories, ingredient_groups,
//    ingredients, ingredient_aliases, qualifiers, descriptors, diets, diet_settings), removing what
//    the JSON no longer has. An ingredient an active or draft rule uses can't be removed.
// 3. reads the active rules with the labels they were checked against, and checks them against
//    the JSON
// 4. stores the release the app downloads (knowledge_base_releases), unless the newest one in
//    this format already has the same version, and keeps the 5 newest of this format (step
//    5.6c: phones are only sent the newest)
//
// Usage:
//   npm run kb:publish
//   npm run kb:publish -- --dry-run      show what would change, and change nothing
//
// Run it after merging changes to packages/engine/data. It publishes the rules too, which the admin
// app can do by itself on the ingredient database that's published already. It connects like
// the imports do (scripts/database.ts): DATABASE_URL or DB_URL, or the linked project with
// SUPABASE_DB_PASSWORD from .env.
import process from 'node:process';
import {
  buildRelease,
  knowledgeBase,
  RELEASE_FORMAT,
  validateKnowledgeBase,
  validateRules,
  type KnowledgeBase,
  type SourceRule,
} from '@isitfoods/engine';
import type pg from 'pg';
import { databaseClient } from './database';

const KEEP_RELEASES = 5;
const dryRun = process.argv.includes('--dry-run');

const problems = validateKnowledgeBase(knowledgeBase);
if (problems.length > 0)
  fail(`The JSON in packages/engine/data has problems:\n- ${problems.join('\n- ')}`);

const client = databaseClient();
await client.connect();
try {
  await client.query('begin');
  // The admin app's approvals and retirements hold this lock too, so none can commit between
  // reading the rules and storing the release, or be judged with a release this is replacing.
  await client.query("select pg_advisory_xact_lock(hashtextextended('rules', 0))");
  const changes = await syncTables(client, knowledgeBase);

  const rules = await activeRules(client);
  const ruleProblems = validateRules(rules, knowledgeBase);
  if (ruleProblems.length > 0) {
    throw new Error(`The active rules have problems:\n- ${ruleProblems.join('\n- ')}`);
  }

  const release = buildRelease(knowledgeBase, rules);
  const newest = await client.query<{ version: string }>(
    `select version from public.knowledge_base_releases
     where format = $1 order by published_at desc limit 1`,
    [RELEASE_FORMAT],
  );
  const unchanged = newest.rows[0]?.version === release.version;
  if (!unchanged) {
    // Republishing an older version makes it the newest again. Later than the newest there is, whatever
    // the clock says, and not now(): the admin app can have published while this waited for the lock.
    await client.query(
      `insert into public.knowledge_base_releases
         (version, format, release, ingredients, rules, published_at)
       values ($1, $2, $3, $4, $5, greatest(clock_timestamp(),
         (select max(r.published_at) + interval '1 microsecond'
          from public.knowledge_base_releases r where r.format = $2)))
       on conflict (version) do update set published_at = excluded.published_at`,
      [
        release.version,
        release.format,
        JSON.stringify(release),
        release.knowledgeBase.ingredients.length,
        rules.length,
      ],
    );
    await client.query(
      `delete from public.knowledge_base_releases
       where format = $1 and version not in (
         select version from public.knowledge_base_releases
         where format = $1 order by published_at desc limit $2)`,
      [RELEASE_FORMAT, KEEP_RELEASES],
    );
  }

  await client.query(dryRun ? 'rollback' : 'commit');
  const added = changes.reduce((sum, c) => sum + c.added, 0);
  const removed = changes.reduce((sum, c) => sum + c.removed, 0);
  if (dryRun) console.log('Dry run: nothing was written.');
  console.log(
    `Ingredient database tables: ${added} added or changed, ${removed} removed (${
      changes
        .filter((c) => c.added + c.removed > 0)
        .map((c) => `${c.table} +${c.added} -${c.removed}`)
        .join(', ') || 'no changes'
    }).`,
  );
  console.log(
    unchanged
      ? `Already published: version ${release.version} (format ${release.format}).`
      : `${dryRun ? 'Would publish' : 'Published'} version ${release.version} (format ${release.format}): ` +
          `${release.knowledgeBase.ingredients.length} ingredients, ${rules.length} active rules.`,
  );
} catch (error) {
  await client.query('rollback').catch(() => {});
  fail(error instanceof Error ? error.message : String(error));
} finally {
  await client.end();
}

interface TableChange {
  table: string;
  added: number;
  removed: number;
}

/** Loads the knowledge base into its tables, row by row as in the JSON, and removes what's gone. */
async function syncTables(db: pg.Client, kb: KnowledgeBase): Promise<TableChange[]> {
  const changes: TableChange[] = [];
  const indexed = <T>(rows: T[]) => rows.map((row, position) => ({ ...row, position }));

  // Upserts the rows, counting only those that are new or different.
  async function upsert(
    table: string,
    columns: string,
    types: string,
    key: string,
    rows: unknown[],
  ) {
    const cols = columns.split(', ');
    const set = cols.filter((c) => !key.split(', ').includes(c));
    const result = await db.query(
      `insert into public.${table} (${columns})
       select ${columns} from jsonb_to_recordset($1::jsonb) as x(${types})
       on conflict (${key}) do update set ${set.map((c) => `${c} = excluded.${c}`).join(', ')}
       where (${set.map((c) => `${table}.${c}`).join(', ')}) is distinct from (${set
         .map((c) => `excluded.${c}`)
         .join(', ')})`,
      [JSON.stringify(rows)],
    );
    changes.push({ table, added: result.rowCount ?? 0, removed: 0 });
  }
  // Removes the rows whose key isn't in the JSON any more.
  async function prune(table: string, key: string, types: string, rows: unknown[]) {
    const cols = key.split(', ');
    const result = await db.query(
      `delete from public.${table} t where not exists (
         select 1 from jsonb_to_recordset($1::jsonb) as x(${types})
         where ${cols.map((c) => `x.${c} = t.${c}`).join(' and ')})`,
      [JSON.stringify(rows)],
    );
    const change = changes.find((c) => c.table === table);
    if (change) change.removed += result.rowCount ?? 0;
  }

  const categories = indexed(kb.categories);
  await upsert(
    'source_categories',
    'id, label, position',
    'id text, label text, position integer',
    'id',
    categories,
  );

  const groups = indexed(kb.groups);
  await upsert(
    'ingredient_groups',
    'id, label, position',
    'id text, label text, position integer',
    'id',
    groups,
  );

  const ingredients = kb.ingredients.map((i, position) => ({
    id: i.id,
    name: i.name,
    group_id: i.group,
    always_contains: i.alwaysContains ?? [],
    may_come_from: i.mayComeFrom ?? [],
    mixture: i.mixture ?? false,
    composite: i.composite ?? false,
    typical_source_us: i.typicalSourceUs ?? null,
    concern: i.concern ?? null,
    how_to_resolve: i.howToResolve ?? null,
    common_in: i.commonIn ?? null,
    notes: i.notes ?? null,
    position,
  }));
  await upsert(
    'ingredients',
    'id, name, group_id, always_contains, may_come_from, mixture, composite, typical_source_us, concern, how_to_resolve, common_in, notes, position',
    'id text, name text, group_id text, always_contains text[], may_come_from text[], mixture boolean, composite boolean, typical_source_us text, concern text, how_to_resolve text, common_in text, notes text, position integer',
    'id',
    ingredients,
  );

  const aliases = kb.ingredients.flatMap((i) =>
    i.aliases.map((alias, position) => ({ ingredient_id: i.id, alias, position })),
  );
  await upsert(
    'ingredient_aliases',
    'ingredient_id, alias, position',
    'ingredient_id text, alias text, position integer',
    'ingredient_id, alias',
    aliases,
  );

  const qualifiers = kb.qualifiers.map((q, position) => ({
    id: q.id,
    label: q.label,
    words: q.words,
    only_from: q.onlyFrom ?? null,
    not_from: q.notFrom ?? null,
    applies_to: q.appliesTo ?? null,
    position,
  }));
  await upsert(
    'qualifiers',
    'id, label, words, only_from, not_from, applies_to, position',
    'id text, label text, words text[], only_from text[], not_from text[], applies_to text[], position integer',
    'id',
    qualifiers,
  );

  const descriptors = kb.descriptors.map((word, position) => ({ word, position }));
  await upsert('descriptors', 'word, position', 'word text, position integer', 'word', descriptors);

  const diets = kb.diets.map((d, position) => ({
    id: d.id,
    label: d.label,
    presets: d.presets,
    excluded: d.excluded,
    position,
  }));
  await upsert(
    'diets',
    'id, label, presets, excluded, position',
    'id text, label text, presets text[], excluded text[], position integer',
    'id',
    diets,
  );

  const settings = kb.diets.flatMap((d) =>
    d.settings.map((s, position) => ({
      id: s.id,
      diet_id: d.id,
      label: s.label,
      categories: s.categories,
      defaults: s.defaults,
      position,
    })),
  );
  await upsert(
    'diet_settings',
    'id, diet_id, label, categories, defaults, position',
    'id text, diet_id text, label text, categories text[], defaults jsonb, position integer',
    'id',
    settings,
  );

  // Removals go from the most dependent table to the least.
  await prune('diet_settings', 'id', 'id text', settings);
  await prune('diets', 'id', 'id text', diets);
  await prune('descriptors', 'word', 'word text', descriptors);
  await prune('qualifiers', 'id', 'id text', qualifiers);
  await prune(
    'ingredient_aliases',
    'ingredient_id, alias',
    'ingredient_id text, alias text',
    aliases,
  );
  await prune('ingredients', 'id', 'id text', ingredients);
  await prune('ingredient_groups', 'id', 'id text', groups);
  await prune('source_categories', 'id', 'id text', categories);
  return changes;
}

/** The active rules, with the labels each was checked against, in the engine's shape. */
async function activeRules(db: pg.Client): Promise<SourceRule[]> {
  const result = await db.query<{
    id: string;
    scope: SourceRule['scope'];
    scope_id: string;
    market: string;
    ingredient_id: string;
    within_ingredient_id: string | null;
    comes_from: string[];
    uses_all: boolean;
    evidence_kind: SourceRule['evidence']['kind'];
    evidence_date: string;
    labels: { product: string; fingerprint: string }[];
  }>(
    `select r.id::text, r.scope, r.scope_id, r.market, r.ingredient_id, r.within_ingredient_id,
       r.comes_from, r.uses_all, r.evidence_kind, to_char(r.evidence_date, 'YYYY-MM-DD') as evidence_date,
       coalesce(
         jsonb_agg(jsonb_build_object('product', l.barcode, 'fingerprint', l.fingerprint)
           order by l.barcode) filter (where l.rule_id is not null),
         '[]'::jsonb) as labels
     from public.rules r
     left join public.rule_labels l on l.rule_id = r.id
     where r.status = 'active'
     group by r.id
     order by r.id`,
  );
  return result.rows.map((r) => ({
    id: r.id,
    scope: r.scope,
    scopeId: r.scope_id,
    market: r.market,
    ingredient: r.ingredient_id,
    ...(r.within_ingredient_id ? { within: r.within_ingredient_id } : {}),
    comesFrom: r.comes_from,
    ...(r.uses_all ? { usesAll: true as const } : {}),
    verifiedLabels: r.labels,
    evidence: { kind: r.evidence_kind, date: r.evidence_date },
  }));
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
