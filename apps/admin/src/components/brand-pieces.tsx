import { useEffect, useState, type ReactNode } from 'react';
import {
  contentHash,
  namesFrom,
  printedBarcode,
  type BrandRuleException,
  type KnowledgeBase,
  type KnowledgeBaseRelease,
} from '@isitfoods/engine';
import { brandRuleProducts } from '../api/client.ts';
import type { BrandRuleRow, ProductFacts, RuleRow } from '../api/types.ts';
import { waitingKey } from '../model/brand-cards.ts';
import {
  judgeContext,
  judgeProduct,
  PAGE_SIZE,
  readProducts,
  readyOnes,
  storedRule,
  type BrandProductRead,
  type JudgeContext,
  type Judged,
  type Stated,
} from '../model/brand-rule.ts';
import { dayMonthYear, joinAnd, listOrigin, todayUtc } from '../model/format.ts';
import { everyPage, inTurns } from '../model/in-turns.ts';
import { Facts, ShopperLink } from './pieces.tsx';

/** Lets the page answer clicks in between. */
export const turns = (stopped: () => boolean) => ({
  pause: () => new Promise<void>((resolve) => setTimeout(resolve)),
  now: () => performance.now(),
  stopped,
});

/** Every product with one of these brand names, with its list read. Throws NotWanted if stopped. */
export async function loadBrandProducts(
  names: readonly string[],
  kb: KnowledgeBase,
  { loaded, stopped }: { loaded?: (soFar: number) => void; stopped: () => boolean },
): Promise<BrandProductRead[]> {
  const facts = await everyPage<ProductFacts>(
    async (after) => {
      const { products, next } = await brandRuleProducts(names, after);
      return { rows: products, next };
    },
    { stopped, ...(loaded && { loaded }) },
  );
  return inTurns(facts, (one) => readProducts([one], kb)[0]!, turns(stopped));
}

/** What a brand rule makes of each product, worked out a bit at a time. Null until it's all done. */
export function useJudged(
  products: readonly BrandProductRead[] | null,
  stated: Stated | null,
  context: JudgeContext,
): Judged[] | null {
  const [done, setDone] = useState<{ of: unknown[]; judged: Judged[] } | null>(null);
  useEffect(() => {
    if (products === null || stated === null) return;
    let gone = false;
    inTurns(
      products,
      (p) => judgeProduct(p, stated, context),
      turns(() => gone),
    ).then(
      (judged) => {
        if (!gone) setDone({ of: [products, stated, context], judged });
      },
      (e: unknown) => {
        if (!gone) throw e;
      },
    );
    return () => {
      gone = true;
    };
  }, [products, stated, context]);
  const now = [products, stated, context];
  return done !== null && done.of.every((x, i) => x === now[i]) ? done.judged : null;
}

/** Counted already while this page is open, so going back and forth doesn't count them again. */
const counted = new Map<string, { key: string; judged: Judged[] }>();

/**
 * The products each brand rule in use could cover and doesn't, counted one brand rule at a time in
 * the background: each takes reading all of the brand's products.
 */
export function useWaiting(
  brands: readonly BrandRuleRow[],
  rules: readonly RuleRow[],
  release: KnowledgeBaseRelease,
): ReadonlyMap<string, Judged[] | 'failed'> {
  const [known, setKnown] = useState<ReadonlyMap<string, Judged[] | 'failed'>>(
    () => new Map([...counted].map(([id, { judged }]) => [id, judged])),
  );
  useEffect(() => {
    let gone = false;
    const stopped = () => gone;
    const count = async () => {
      const today = todayUtc(new Date());
      const kbVersion = contentHash(JSON.stringify(release.knowledgeBase));
      for (const brand of brands) {
        const key = waitingKey(brand, rules, kbVersion);
        if (brand.status !== 'active' || counted.get(brand.id)?.key === key) continue;
        let judged: Judged[] | 'failed';
        try {
          const kb = release.knowledgeBase;
          const products = await loadBrandProducts(brand.brand_texts, kb, { stopped });
          const stated = storedRule(brand);
          const context = judgeContext(rules, brand.id, release, today);
          const all = await inTurns(
            products,
            (p) => judgeProduct(p, stated, context),
            turns(stopped),
          );
          judged = readyOnes(all);
          counted.set(brand.id, { key, judged });
        } catch {
          judged = 'failed';
        }
        if (gone) return;
        setKnown((k) => new Map([...k, [brand.id, judged]]));
      }
    };
    void count();
    return () => {
      gone = true;
    };
  }, [brands, rules, release]);
  return known;
}

/** What a brand rule says, as its card and its approval show it. */
export function StatedFacts({
  stated,
  kb,
  more = [],
}: {
  stated: Stated;
  kb: KnowledgeBase;
  more?: readonly { label: string; value: ReactNode }[];
}) {
  const { rule, evidence } = stated;
  return (
    <Facts
      rows={[
        { label: 'Brand', value: quoted(rule.brandTexts) },
        {
          label: 'Maker',
          value:
            rule.brandOwners.length > 0 ? quoted(rule.brandOwners) : 'Only products without one',
        },
        { label: 'Fact', value: `Comes from ${namesFrom(kb).sources(rule.comesFrom)}` },
        {
          label: 'Evidence',
          value: (
            <span className="stack">
              <span>
                {evidence.kind === 'certification'
                  ? 'A certification'
                  : 'A statement from the maker'}
                , {dayMonthYear(evidence.date)}
              </span>
              {evidence.note !== null && <span className="wrap">“{evidence.note}”</span>}
              {evidence.link !== null && <ShopperLink link={evidence.link} />}
            </span>
          ),
        },
        ...more,
      ]}
    />
  );
}

const quoted = (names: readonly string[]) => joinAnd(names.map((n) => `“${n}”`));

/** "Enzymes (in cheese)". */
export function spotName(ingredient: string, within: string | null | undefined, kb: KnowledgeBase) {
  const names = namesFrom(kb);
  return `${names.entry(ingredient)}${within ? ` (in ${names.inSentence(within)})` : ''}`;
}

/** "“Reserve” in the name", or the product. */
export function exceptionName(
  exception: BrandRuleException,
  products: readonly BrandProductRead[] = [],
): string {
  if ('words' in exception) return `“${exception.words}” in its name`;
  const found = products.find((p) => p.barcode === exception.barcode);
  const printed = printedBarcode(exception.barcode);
  return found ? `${found.title} (${printed})` : `Barcode ${printed}`;
}

/** Its size, barcode and whatever else tells it from its look-alikes, in small print. */
export function ProductLine({
  title,
  facts,
  more = [],
}: {
  title: string;
  facts: ProductFacts;
  more?: readonly string[];
}) {
  return (
    <>
      {title}
      <span className="small muted">
        {' '}
        {[facts.product.size, printedBarcode(facts.barcode), ...more].filter(Boolean).join(' · ')}
      </span>
    </>
  );
}

/** A product's list, folded away under where it's from. */
export function FoldedList({ facts }: { facts: ProductFacts }) {
  const { ingredients } = facts;
  if (!ingredients) return null;
  return (
    <details className="small">
      <summary>{listOrigin(ingredients.source, ingredients.source_date)}</summary>
      <p className="list-text">{ingredients.text}</p>
    </details>
  );
}

/** Brings what's new on the page into view: the start of a list, or of the next step. */
export function showFromTop(element: HTMLElement | null) {
  element?.scrollIntoView({ block: 'start' });
}

/** Which page of a long list, with the way to the others. */
export function Pager({ page, of, go }: { page: number; of: number; go: (page: number) => void }) {
  if (of < 2) return null;
  return (
    <nav className="row" aria-label="Pages">
      <button
        type="button"
        className="button button-small"
        disabled={page === 0}
        onClick={() => go(page - 1)}
      >
        Previous {PAGE_SIZE}
      </button>
      <span className="small">
        Page {page + 1} of {of}
      </span>
      <button
        type="button"
        className="button button-small"
        disabled={page === of - 1}
        onClick={() => go(page + 1)}
      >
        Next {PAGE_SIZE}
      </button>
    </nav>
  );
}

/** The credit Open Food Facts' license asks for. */
export function OpenFoodFactsCredit() {
  return (
    <p className="small muted">
      Includes data from Open Food Facts, available under the Open Database License.{' '}
      <a
        href="https://opendatacommons.org/licenses/odbl/1.0/"
        target="_blank"
        rel="noopener noreferrer"
      >
        License
      </a>
    </p>
  );
}

export const productCount = (count: number) => (count === 1 ? '1 product' : `${count} products`);
