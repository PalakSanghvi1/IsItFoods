import { useMemo, useRef, useState } from 'react';
import { keepMember } from '../api/client.ts';
import type { BrandRuleRow } from '../api/types.ts';
import type { AdminData } from '../App.tsx';
import type { NewsState } from '../components/brand-news.ts';
import {
  OpenFoodFactsCredit,
  Pager,
  productCount,
  showFromTop,
  spotName,
  StatedFacts,
} from '../components/brand-pieces.tsx';
import type { Attempt, Say } from '../components/notice.tsx';
import { Problem } from '../components/pieces.tsx';
import { memberViews, type MemberView } from '../model/brand-cards.ts';
import { pageOf, storedRule } from '../model/brand-rule.ts';
import { todayUtc } from '../model/format.ts';
import { AllStillHold, Member, useChecks } from './BrandMembers.tsx';
import { NewProducts } from './NewProducts.tsx';

/**
 * What a brand rule has waiting, in the review queue (build plan step 5.6e): the products it could
 * cover, its products whose list changed, and those it wouldn't take in now.
 */
export function BrandNewsDetail({
  brand,
  data,
  state,
  again,
  attempt,
  say,
  reload,
}: {
  brand: BrandRuleRow;
  data: AdminData;
  state: NewsState;
  /** Reads the brand rule's news again. */
  again: () => void;
  attempt: Attempt;
  say: Say;
  reload: () => Promise<void>;
}) {
  const kb = data.release.knowledgeBase;
  const stated = useMemo(() => storedRule(brand), [brand]);
  const [running, setRunning] = useState(false);
  const { rules, release } = data;
  const today = todayUtc(new Date());
  const { news } = state;
  const members = useMemo(
    () => memberViews(news?.members ?? [], brand, rules, release, today),
    [news, brand, rules, release, today],
  );
  const factsKeys = new Map(news?.members.map((m) => [m.rule_id, m.facts_key]));
  // Read again since, one that's checked or kept by now isn't here any more.
  const changed = members.filter((m) => m.changed && m.notTakenIn === null);
  const notTakenIn = members.filter((m) => m.notTakenIn !== null);
  const keep = (m: MemberView) => async () => {
    await keepMember(m.ruleId, factsKeys.get(m.ruleId) ?? '');
    say(`${m.title} is kept. Nothing changes on phones.`);
    again();
  };
  const shared = { brand, attempt, say, reload };
  return (
    <section className="card split-detail">
      <div className="between">
        <h2 className="wrap">
          {brand.name}: {spotName(brand.ingredient_id, brand.within_ingredient_id, kb)}
        </h2>
        <a href={`#rules/${brand.id}`}>Its card</a>
      </div>
      <StatedFacts stated={stated} kb={kb} />
      {state.failed !== null && (
        <>
          <Problem text={`This couldn’t be read again, so it’s shown as it was. ${state.failed}`} />
          <div className="row">
            <button type="button" className="button button-small" onClick={again}>
              Try again
            </button>
          </div>
        </>
      )}
      {news !== null && news.ready > 0 && (
        <>
          <h3>New products</h3>
          <p className="muted">
            They have the brand’s name and the ingredient, and nobody has looked at them since they
            came in or their list changed. Nothing covers them until you tick them.
          </p>
          <NewProducts
            brand={brand}
            data={data}
            state={state}
            again={again}
            attempt={attempt}
            say={say}
            reload={reload}
            setRunning={setRunning}
          />
        </>
      )}
      <fieldset className="panel-fields" disabled={running}>
        {changed.length > 0 && (
          <>
            <h3>Products whose list changed</h3>
            <p className="muted">
              The rule was checked against another list, so on phones {productCount(changed.length)}{' '}
              {changed.length === 1 ? 'goes' : 'go'} by what the label and the database say. Nothing
              else takes {changed.length === 1 ? 'its' : 'their'} place until you decide.
            </p>
            <Members members={changed} {...shared} />
          </>
        )}
        {notTakenIn.length > 0 && (
          <>
            <h3>Not this brand’s any more</h3>
            <p className="muted">
              An import changed {notTakenIn.length === 1 ? 'its' : 'their'} brand, maker or name.
              Keep {notTakenIn.length === 1 ? 'it' : 'each'} if the evidence still covers it, or
              retire it.
            </p>
            <Members members={notTakenIn} keep={keep} {...shared} />
          </>
        )}
      </fieldset>
      {members.length > 0 && <OpenFoodFactsCredit />}
    </section>
  );
}

/** Some of a brand rule's products, a page at a time, with one button for the page's changed lists. */
function Members({
  members,
  keep,
  brand,
  attempt,
  say,
  reload,
}: {
  members: readonly MemberView[];
  keep?: (m: MemberView) => () => Promise<void>;
  brand: BrandRuleRow;
  attempt: Attempt;
  say: Say;
  reload: () => Promise<void>;
}) {
  const [at, setAt] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  const checks = useChecks({ say, reload });
  const { items, page, of } = pageOf(members, at);
  return (
    <>
      <ul className="stack product-list" ref={list}>
        {items.map((m) => (
          <Member
            key={`${m.ruleId}/${m.facts.ingredients?.fingerprint}`}
            brand={brand}
            member={m}
            checks={checks}
            keep={keep?.(m) ?? null}
            attempt={attempt}
            say={say}
            reload={reload}
          />
        ))}
      </ul>
      <AllStillHold members={items} checks={checks} />
      <Pager
        page={page}
        of={of}
        go={(to) => {
          setAt(to);
          showFromTop(list.current);
        }}
      />
    </>
  );
}
