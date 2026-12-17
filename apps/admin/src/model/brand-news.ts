/**
 * What a brand rule in use has for the owner to look at (build plan step 5.6e): products its names
 * find that it could cover, and its own products whose list changed or that it wouldn't take in now.
 * The database leaves out what's been decided already (brand_rule_news), and the rules engine says
 * what's left of the rest. Plain and tested, and the imports run it too (scripts/brand-rule-news.ts).
 */
import { brandTakesIn, contentHash, type BrandRule, type KnowledgeBase } from '@isitfoods/engine';
import type { BrandRuleNewsPage, BrandRuleRow, LookedAt, RuleRow } from '../api/types.ts';
import { readMemberRow, type ReadMemberRow } from './brand-cards.ts';
import {
  judgeProduct,
  memberProduct,
  readProducts,
  type BrandProductRead,
  type JudgeContext,
  type Judged,
  type Stated,
} from './brand-rule.ts';
import { everyPage, inTurns } from './in-turns.ts';

/** One of a brand rule's products to look at, with its list read by the engine. */
export type NewsMember = ReadMemberRow & {
  /** What our sources say it is, for keeping it as the owner saw it (admin_keep_member). */
  facts_key: string;
};

export interface BrandNews {
  /** Products it could cover, and those it can't though they have the ingredient there. */
  products: BrandProductRead[];
  /** Of those, how many it could cover. */
  ready: number;
  /** Its own products whose list changed, or that it wouldn't take in now. */
  members: NewsMember[];
  /** Products the owner didn't tick, which stay away until their list changes. */
  putAway: number;
}

/**
 * Reads a brand rule's news, a page at a time, with the engine looking at each product. `notAtSpot`
 * are those without the ingredient at its spot, for the page to record so they aren't read again.
 */
export async function readNews(
  stated: Stated,
  context: JudgeContext,
  load: (after: string | null) => Promise<BrandRuleNewsPage>,
  turns: Parameters<typeof inTurns>[2],
): Promise<{ news: BrandNews; notAtSpot: LookedAt[] }> {
  const pages = await everyPage<BrandRuleNewsPage>(
    async (after) => {
      const page = await load(after);
      return { rows: [page], next: page.next };
    },
    { stopped: turns.stopped },
  );
  const kb = context.release.knowledgeBase;
  const judged = await inTurns(
    pages.flatMap((p) => p.products),
    (facts) => {
      const product = readProducts([facts], kb)[0]!;
      return { product, judged: judgeProduct(product, stated, context) };
    },
    turns,
  );
  const members = await inTurns(
    pages.flatMap((p) => p.members).filter((m) => needsLook(m, stated.rule)),
    (row): NewsMember => ({ ...readMemberRow(row, kb), facts_key: row.facts_key }),
    turns,
  );
  return {
    news: {
      products: judged.filter((j) => isShown(j.judged)).map((j) => j.product),
      ready: judged.filter((j) => j.judged.state === 'ready').length,
      members,
      putAway: pages.at(-1)?.put_away ?? 0,
    },
    notAtSpot: judged.flatMap(({ judged: j }) =>
      j.state === 'not_at_spot' && j.facts.ingredients ? [lookedAt(j)] : [],
    ),
  };
}

/**
 * Whether a product is shown beside those a brand rule could cover: those it could, and those that
 * have the ingredient there and can't be, with why. An exception, a product it covers by now and one
 * without the ingredient are nothing to look at.
 */
export const isShown = (j: Pick<Judged, 'state'>) =>
  j.state === 'ready' || j.state === 'refused' || j.state === 'has_rule';

/**
 * Whether one of a brand rule's products is for the owner to look at. The database also sends some
 * whose name only may have an exception's words.
 */
function needsLook(row: BrandRuleNewsPage['members'][number], rule: BrandRule): boolean {
  return (
    row.facts.ingredients?.fingerprint !== row.checked_fingerprint ||
    !brandTakesIn(rule, memberProduct(row.facts).facts).takenIn
  );
}

/** A product with the list the owner, or the engine, looked at. */
export const lookedAt = (j: Pick<Judged, 'barcode' | 'facts'>): LookedAt => ({
  barcode: j.barcode,
  fingerprint: j.facts.ingredients?.fingerprint ?? '',
});

/** Whether there's anything for the owner to do about a brand rule. */
export const isWaiting = (news: BrandNews | null | undefined): news is BrandNews =>
  news != null && (news.ready > 0 || news.members.length > 0);

/** "Could cover 3 new products", "2 products’ lists changed", for its card in the queue. */
export function newsLines(news: BrandNews, rule: BrandRule): string[] {
  const { ready, members } = news;
  const notTakenIn = members.filter(
    (m) => !brandTakesIn(rule, memberProduct(m.facts).facts).takenIn,
  ).length;
  const changed = members.length - notTakenIn;
  return [
    ...(ready > 0
      ? [`Could cover ${ready === 1 ? '1 new product' : `${ready} new products`}`]
      : []),
    ...(changed > 0
      ? [changed === 1 ? '1 product’s list changed' : `${changed} products’ lists changed`]
      : []),
    ...(notTakenIn > 0
      ? [
          notTakenIn === 1
            ? '1 product isn’t this brand’s any more'
            : `${notTakenIn} products aren’t this brand’s any more`,
        ]
      : []),
  ];
}

/**
 * What a product without the ingredient at the spot was judged with: the ingredient database, and
 * the engine that read its list (`engine`, a hash of its source). Either can find the ingredient
 * where the last one didn't, so such a product is looked at again when one changes.
 */
export const judgedWith = (kb: KnowledgeBase, engine: string): string =>
  contentHash(JSON.stringify([engine, kb]));

/**
 * What a brand rule's news rests on: it's read again when this changes, and not each time the page
 * loads. Its names, makers and exceptions, the active rules for its ingredient, its own products'
 * lists, and what they're judged with.
 */
export function newsKey(
  brand: BrandRuleRow,
  rules: readonly RuleRow[],
  judged: ReturnType<typeof judgedWith>,
): string {
  return contentHash(
    JSON.stringify([
      judged,
      brand.brand_texts,
      brand.brand_owners,
      brand.exceptions.map((x) => x.barcode ?? x.words),
      rules
        .filter((r) => r.status === 'active' && r.ingredient_id === brand.ingredient_id)
        .map((r) => [r.id, r.labels.map((l) => [l.fingerprint, l.current_fingerprint])])
        .sort(([a], [b]) => (String(a) < String(b) ? -1 : 1)),
    ]),
  );
}
