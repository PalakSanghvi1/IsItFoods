// Checks publishing the ingredient database against a local Supabase, the way the app will use it
// (build plan step 3.7): publish, download the release as a signed-in shopper and read it with the
// engine, hear "unchanged" when nothing changed, then add a verified rule, publish again, and hear
// that it changed, with the rule in the release. CI runs it after `npx supabase start`.
//
// Usage:
//   npx supabase status -o env > supabase.env
//   npx tsx --env-file=supabase.env scripts/check-knowledge-base.ts
//
// It writes a test rule with the local database connection, so never point it at the hosted
// project.
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { isDeepStrictEqual } from 'node:util';
import {
  buildRelease,
  knowledgeBase,
  readRelease,
  RELEASE_FORMAT,
  rulesForProduct,
  type SourceRule,
} from '@isitfoods/engine';
import { databaseClient } from './database';

const api = process.env.API_URL;
const publicKey = process.env.ANON_KEY ?? process.env.PUBLISHABLE_KEY;
const dbUrl = process.env.DB_URL ?? process.env.DATABASE_URL;
if (!api || !publicKey || !dbUrl) {
  console.error('Run with the variables from `npx supabase status -o env`.');
  process.exit(1);
}
for (const url of [api, dbUrl]) {
  if (!/^(http|postgres(ql)?):\/\/([^@/]*@)?(127\.0\.0\.1|localhost)[:/]/.test(url)) {
    console.error('This check only runs against a local Supabase.');
    process.exit(1);
  }
}

let failures = 0;
function check(ok: boolean, what: string, detail: unknown) {
  console.log(`${ok ? 'ok    ' : 'FAILED'} ${what}`);
  if (!ok) {
    console.log(`       got: ${JSON.stringify(detail)?.slice(0, 1500)}`);
    failures++;
  }
}

function publish(): string {
  const run = spawnSync('npx', ['tsx', 'scripts/publish-knowledge-base.ts'], {
    env: process.env,
    encoding: 'utf8',
    shell: true,
  });
  if (run.status !== 0) {
    console.error(run.stdout, run.stderr);
    process.exit(1);
  }
  return run.stdout;
}

const signIn = await fetch(`${api}/auth/v1/signup`, {
  method: 'POST',
  headers: { apikey: publicKey, 'Content-Type': 'application/json' },
  body: '{}',
});
const token = ((await signIn.json()) as { access_token?: string }).access_token;
check(signIn.status === 200 && typeof token === 'string', 'sign in anonymously', signIn.status);
if (!token) process.exit(1);
const shopper = {
  apikey: publicKey,
  Authorization: `Bearer ${token}`,
  'Content-Type': 'application/json',
};

interface Update {
  version: string | null;
  changed: boolean;
  release?: unknown;
}
async function update(have: string | null): Promise<Update> {
  const res = await fetch(`${api}/rest/v1/rpc/knowledge_base_update`, {
    method: 'POST',
    headers: shopper,
    body: JSON.stringify({ have, supported_format: RELEASE_FORMAT }),
  });
  return (await res.json()) as Update;
}

// The copy the app ships with, built from the same JSON, with no rules.
const bundled = buildRelease(knowledgeBase, []);

const before = await update(bundled.version);
check(
  before.version === null && before.changed === false && !('release' in before),
  'before anything is published, the app keeps the copy it ships with',
  before,
);

// 1. The first publish loads the tables and stores a release.
const first = publish();
check(
  first.includes(`Published version ${bundled.version}`),
  'publish stores the first release',
  first,
);

const fresh = await update(null);
const read = readRelease(fresh.release);
check(
  fresh.changed && fresh.version === bundled.version && read.problems.length === 0,
  'an app with no release downloads it, and the engine reads it',
  { changed: fresh.changed, version: fresh.version, problems: read.problems },
);
check(
  read.release?.knowledgeBase.ingredients.length === knowledgeBase.ingredients.length,
  `with all ${knowledgeBase.ingredients.length} ingredients`,
  read.release?.knowledgeBase.ingredients.length,
);

const same = await update(bundled.version);
check(
  same.changed === false && !('release' in same),
  'an app that ships with the same ingredient database is told nothing changed, and downloads nothing',
  same,
);

const tables = await fetch(`${api}/rest/v1/ingredient_aliases?select=alias`, {
  headers: { ...shopper, Prefer: 'count=exact', Range: '0-0' },
});
const aliasCount = Number(tables.headers.get('content-range')?.split('/')[1]);
const expectedAliases = knowledgeBase.ingredients.reduce((n, i) => n + i.aliases.length, 0);
check(
  aliasCount === expectedAliases,
  `the tables have all ${expectedAliases} spellings`,
  aliasCount,
);

// 2. Publishing again with nothing changed changes nothing.
const second = publish();
check(
  second.includes('0 added or changed, 0 removed') &&
    second.includes(`Already published: version ${bundled.version}`),
  'publishing again with nothing changed writes nothing',
  second,
);

// 3. A verified rule changes the release.
const db = databaseClient();
await db.connect();
await db.query(
  `insert into public.rules
     (id, scope, scope_id, ingredient_id, comes_from, evidence_kind, evidence_date, status, verified_at)
   values ('30000000-0000-0000-0000-000000000001', 'product', '00012345678905', 'enzymes', '{plant}',
     'manufacturer_statement', '2026-10-01', 'active', now());
   insert into public.rule_labels (rule_id, barcode, fingerprint)
   values ('30000000-0000-0000-0000-000000000001', '00012345678905', 'abc');
   -- One whose maker uses several sources (step 5.7).
   insert into public.rules
     (id, scope, scope_id, ingredient_id, comes_from, uses_all, evidence_kind, evidence_date, status,
      verified_at)
   values ('30000000-0000-0000-0000-000000000002', 'product', '00098765432109', 'enzymes',
     '{slaughter,fermentation_additive}', true, 'manufacturer_statement', '2026-10-01', 'active', now());
   insert into public.rule_labels (rule_id, barcode, fingerprint)
   values ('30000000-0000-0000-0000-000000000002', '00098765432109', 'def');`,
);
// Older releases, in this format and another, to see which publishing keeps (step 5.6c).
await db.query(
  `insert into public.knowledge_base_releases (version, format, release, ingredients, rules, published_at)
   select 'old-' || n, $1::integer, '{}'::jsonb, 0, 0, now() - n * interval '1 day' from generate_series(1, 7) n
   union all
   select 'other-' || n, $1::integer + 1, '{}'::jsonb, 0, 0, now() - n * interval '1 day'
   from generate_series(1, 6) n`,
  [RELEASE_FORMAT],
);
const kept = async () =>
  (
    await db.query<{ version: string; format: number }>(
      `select version, format from public.knowledge_base_releases order by format, published_at desc`,
    )
  ).rows;
const before3 = await kept();

const third = publish();
check(
  third.includes('2 active rules') && third.includes('Published version'),
  'publishing after a rule is approved stores a new release',
  third,
);
const after3 = await kept();
const newestFour = before3.filter((r) => r.format === RELEASE_FORMAT).slice(0, 4);
check(
  JSON.stringify(after3.filter((r) => r.format === RELEASE_FORMAT).slice(1)) ===
    JSON.stringify(newestFour) &&
    after3.filter((r) => r.format === RELEASE_FORMAT).length === 5 &&
    after3.filter((r) => r.format !== RELEASE_FORMAT).length === 6,
  'and keeps the 5 newest in its format, leaving other formats’ as they are',
  after3,
);
// As publishing from the admin page would read them (publish_rules), so the two make the same release.
const { rows: own } = await db.query<{ rules: SourceRule[] }>(
  'select public.release_rules() as rules',
);
await db.query(
  `delete from public.knowledge_base_releases where version like 'old-%' or version like 'other-%'`,
);

const changed = await update(bundled.version);
const withRule = readRelease(changed.release);
check(
  changed.changed && changed.version !== bundled.version && withRule.problems.length === 0,
  'the app is told the ingredient database changed, and reads the new release',
  { changed: changed.changed, version: changed.version, problems: withRule.problems },
);
check(
  isDeepStrictEqual(withRule.release?.rules, own[0]!.rules) &&
    withRule.release?.rules.map((r) => r.usesAll).join() === ',true',
  'with the rules as the database itself sends them, one saying the maker uses all its sources',
  { release: withRule.release?.rules, database: own[0]?.rules },
);
const covering = rulesForProduct(
  withRule.release?.rules ?? [],
  { barcode: '00012345678905' },
  'abc',
);
check(
  covering.rules.length === 1 && covering.rules[0]!.comesFrom.join() === 'plant',
  'and the rule covers its product, ready for the verdict',
  covering,
);
const relabeled = rulesForProduct(
  withRule.release?.rules ?? [],
  { barcode: '00012345678905' },
  'new label',
);
check(relabeled.stale.length === 1, 'until the label changes, when it stops applying', relabeled);

const latest = await update(changed.version);
check(latest.changed === false, 'the app with the new release is told nothing changed', latest);

const anonymous = await fetch(`${api}/rest/v1/rpc/knowledge_base_update`, {
  method: 'POST',
  headers: { apikey: publicKey, 'Content-Type': 'application/json' },
  body: JSON.stringify({ have: null, supported_format: RELEASE_FORMAT }),
});
check(anonymous.status === 401, 'without a session, nothing can be downloaded', anonymous.status);

// The checks that follow expect only the first rule, here and on phones.
await db.query(`delete from public.rules where id = '30000000-0000-0000-0000-000000000002'`);
await db.end();
const last = publish();
check(last.includes('1 active rules'), 'a rule that’s gone leaves the next release', last);

if (failures > 0) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log('\nAll checks passed.');
