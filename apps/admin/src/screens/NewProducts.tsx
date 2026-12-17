import { useMemo, useState } from 'react';
import { addException, putAwayProducts } from '../api/client.ts';
import type { BrandRuleRow } from '../api/types.ts';
import type { AdminData } from '../App.tsx';
import type { NewsState } from '../components/brand-news.ts';
import { productCount } from '../components/brand-pieces.tsx';
import type { Attempt, Say } from '../components/notice.tsx';
import { lookedAt } from '../model/brand-news.ts';
import { storedRule } from '../model/brand-rule.ts';
import { newRun, type Done } from '../model/brand-run.ts';
import { BrandProducts, type Adding, type Looked } from './BrandProducts.tsx';

const newId = () => crypto.randomUUID();

/**
 * The products a brand rule in use could cover and doesn't, to tick and cover with one approval, as
 * writing one does. In the review queue, and on the brand rule's own card.
 */
export function NewProducts({
  brand,
  data,
  state,
  again,
  attempt,
  say,
  reload,
  wait,
  setRunning,
}: {
  brand: BrandRuleRow;
  data: AdminData;
  state: NewsState;
  /** Reads the brand rule's news again. */
  again: () => void;
  attempt: Attempt;
  say: Say;
  reload: () => Promise<void>;
  /** Its changed products are being checked again, so approving waits. */
  wait: boolean;
  /** An approval is being stored, so what's around it waits. */
  setRunning: (running: boolean) => void;
}) {
  const stated = useMemo(() => storedRule(brand), [brand]);
  const [run] = useState(() => newRun(brand.id, newId));
  const [looked, setLooked] = useState<Looked>({ ticks: null, seen: new Map() });
  const products = state.news?.products ?? [];
  const refresh = async () => {
    await reload();
    again();
  };

  const adding: Adding = {
    brandRuleId: brand.id,
    wait,
    except: (j, why, note, requestId) =>
      attempt(async () => {
        await addException({
          brand_rule_id: brand.id,
          request_id: requestId,
          exception: { barcode: j.barcode, why, note },
          retire: [],
          note: null,
        });
        say(`${j.title} is an exception of ${brand.name}’s brand rule, so it won’t come back.`);
        await reload();
      }),
    putAway: (these) =>
      attempt(async () => {
        const { changed } = await putAwayProducts(brand.id, these.map(lookedAt));
        say(
          `${productCount(these.length - changed.length)} put away. They come back if their list changes.${
            changed.length > 0
              ? ` ${productCount(changed.length)} changed since you looked, so look again.`
              : ''
          }`,
          { done: changed.length === 0, gone: true },
        );
        await refresh();
      }),
  };

  return (
    <BrandProducts
      data={data}
      stated={stated}
      exceptions={[]}
      products={products}
      reading={state.stale}
      adding={adding}
      run={run}
      looked={looked}
      setLooked={setLooked}
      setRunning={setRunning}
      reload={reload}
      refresh={refresh}
      done={async (result) => {
        const titles = new Map(products.map((p) => [p.barcode, p.title]));
        say(whatCame(brand.name, result, titles), {
          done: result.covered > 0 && result.not.length === 0 && result.stillWaiting === 0,
          gone: true,
        });
        await refresh();
      }}
    />
  );
}

/** What came of covering more products, for the top of the page. */
function whatCame(name: string, done: Done, titles: ReadonlyMap<string, string>): string {
  const said = [
    done.covered > 0
      ? `${name}’s brand rule covers ${productCount(done.covered)} more. Phones get ${done.covered === 1 ? 'it' : 'them'} once you publish.`
      : `${name}’s brand rule covers none of them.`,
  ];
  if (done.not.length > 0) {
    const some = done.not.slice(0, 5).map((n) => `${titles.get(n.barcode) ?? n.barcode}: ${n.why}`);
    const more = done.not.length - some.length;
    said.push(`Not covered: ${some.join(' ')}${more > 0 ? ` And ${more} more.` : ''}`);
  }
  if (done.putAway > 0) {
    said.push(
      `${productCount(done.putAway)} you didn’t tick ${done.putAway === 1 ? 'is' : 'are'} put away.`,
    );
  }
  if (done.stillWaiting > 0) {
    said.push(
      `${productCount(done.stillWaiting)} you didn’t tick couldn’t be put away, so look again.`,
    );
  }
  return said.join(' ');
}
