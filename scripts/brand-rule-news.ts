// What an import ends with: how many brand rules have products waiting for the owner in the admin
// page's review queue (build plan step 5.6e). It only reads, and has the rules engine look at the
// same products with the page's own code, so what it says is what the queue will show.
import { readRelease, RELEASE_FORMAT, validateRules, type SourceRule } from '@isitfoods/engine';
import type pg from 'pg';
import type { BrandRuleNewsPage, BrandRuleRow } from '../apps/admin/src/api/types.ts';
import { isWaiting, newsLines, readNews } from '../apps/admin/src/model/brand-news.ts';
import { storedRule } from '../apps/admin/src/model/brand-rule.ts';

/**
 * Says which brand rules have products waiting. The import has done its work by then, so if this
 * goes wrong, it's only said.
 */
export async function sayBrandRuleNews(client: pg.Client): Promise<void> {
  try {
    for (const line of await brandRuleNews(client)) console.log(line);
  } catch (error) {
    // No such function or column: the database is older than this script.
    const older = ['42883', '42703'].includes((error as { code?: string }).code ?? '');
    console.log(
      older
        ? 'Brand rules weren’t checked for new products: run npm run db:push, then the import again.'
        : `Brand rules couldn’t be checked for new products: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function brandRuleNews(client: pg.Client): Promise<string[]> {
  const { rows: brands } = await client.query<BrandRuleRow>(
    `select b.id, b.name, b.brand_texts, b.brand_owners, b.market, b.ingredient_id,
       b.within_ingredient_id, b.comes_from, b.uses_all, b.status,
       jsonb_build_object('id', e.id, 'kind', b.evidence_kind, 'date', b.evidence_date,
         'link', e.link, 'note', e.note) as evidence,
       coalesce((select jsonb_agg(jsonb_build_object('barcode', x.barcode, 'words', x.words))
         from public.brand_rule_exceptions x where x.brand_rule_id = b.id), '[]') as exceptions
     from public.brand_rules b join public.evidence e on e.id = b.evidence_id
     where b.status = 'active' order by b.name, b.id`,
  );
  if (brands.length === 0) return [];

  const { rows: releases } = await client.query<{ release: unknown }>(
    `select release from public.knowledge_base_releases where format = $1
     order by published_at desc limit 1`,
    [RELEASE_FORMAT],
  );
  const { release, problems } = readRelease(releases[0]?.release);
  if (!release) throw new Error(`the published ingredient database can’t be used: ${problems[0]}`);
  const { rows: active } = await client.query<{ rules: SourceRule[] }>(
    'select public.release_rules() as rules',
  );
  const rules = active[0]!.rules;
  const rulesValid = validateRules(rules, release.knowledgeBase).length === 0;
  const { rows: members } = await client.query<{ id: string; brand_rule_id: string }>(
    `select id, brand_rule_id from public.rules where brand_rule_id is not null and status = 'active'`,
  );

  const waiting: string[] = [];
  for (const brand of brands) {
    const stated = storedRule(brand);
    const { news } = await readNews(
      stated,
      {
        active: rules,
        rulesValid,
        members: new Set(members.filter((m) => m.brand_rule_id === brand.id).map((m) => m.id)),
        release,
        today: new Date().toISOString().slice(0, 10),
      },
      async (after) => {
        // Without what the page judged with: this script's engine can be another, so it looks at
        // the products without the ingredient again.
        const { rows } = await client.query<{ news: BrandRuleNewsPage }>(
          'select public.brand_rule_news($1, null, $2, 500) as news',
          [brand.id, after],
        );
        return rows[0]!.news;
      },
      { pause: () => Promise.resolve(), now: () => performance.now(), stopped: () => false },
    );
    if (isWaiting(news)) {
      const lines = newsLines(news, stated.rule).map((l) => l[0]!.toLowerCase() + l.slice(1));
      waiting.push(`  ${brand.name}: ${lines.join(', ')}`);
    }
  }
  const of = brands.length === 1 ? '1 brand rule' : `${brands.length} brand rules`;
  if (waiting.length === 0) return [`Brand rules with new products: none of ${of}.`];
  return [
    `Brand rules with new products: ${waiting.length} of ${of}. Look at them in the admin page’s review queue (press Refresh there if it’s open):`,
    ...waiting,
  ];
}
