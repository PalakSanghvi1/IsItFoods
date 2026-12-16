import { useMemo, useState } from 'react';
import { namesFrom, type EvidenceKind, type RuleScope } from '@isitfoods/engine';
import { ApiError, retireRule } from '../api/client.ts';
import type { BrandRuleRow, RuleRow } from '../api/types.ts';
import type { AdminData } from '../App.tsx';
import { useWaiting } from '../components/brand-pieces.tsx';
import { Facts, NoteForm, Photo, Pill, ShopperLink } from '../components/pieces.tsx';
import { productRules } from '../model/brand-cards.ts';
import { startFrom } from '../model/brand-rule.ts';
import { dayMonthYear } from '../model/format.ts';
import { reusableEvidence } from '../model/more.ts';
import { byBrandRule, publication } from '../model/publication.ts';
import { productTitle } from '../model/queue.ts';
import { saidBy } from '../model/review.ts';
import { BrandRuleCard, UnfinishedCard, type Attempt } from './BrandRuleCard.tsx';
import { MoreProducts } from './MoreProducts.tsx';
import { NewRule } from './NewRule.tsx';
import { Publish } from './Publish.tsx';
import { CarryOn, WriteBrandRule } from './WriteBrandRule.tsx';

const SCOPES: Record<RuleScope, string> = {
  product: 'Product',
  product_line: 'Product line',
  brand: 'Brand',
  manufacturer: 'Manufacturer',
};

const KINDS: Record<EvidenceKind, string> = {
  manufacturer_statement: 'A statement from the maker',
  certification: 'A certification',
  label_qualifier: 'Wording printed on the label',
  community_report: 'A shopper’s word',
};

/** What's being written, at the top of the page: one thing at a time. */
type Writing =
  | { kind: 'rule' }
  /** `start`: from a product's rule, with its evidence. */
  | { kind: 'brand'; start: ReturnType<typeof startFrom> }
  | { kind: 'carry_on'; brand: BrandRuleRow };

const NO_BRANDS: BrandRuleRow[] = [];

export function Rules({
  data,
  selected,
  reload,
}: {
  data: AdminData;
  /** The brand rule the address is about. */
  selected: string | null;
  reload: () => Promise<void>;
}) {
  const [retired, setRetired] = useState(false);
  const [writing, setWriting] = useState<Writing | null>(null);
  const [notice, setNotice] = useState<{ text: string; done: boolean } | null>(null);
  const { rules, release } = data;
  const changes = useMemo(() => publication(rules, release.rules), [rules, release]);
  const unpublished = useMemo(() => {
    const { brands } = byBrandRule(changes, rules);
    return {
      rules: new Set([...changes.toAdd, ...changes.toChange]),
      brands: new Map(
        brands.map((b) => [b.brandRuleId, b.toAdd.length + b.toChange.length + b.toRemove.length]),
      ),
    };
  }, [changes, rules]);
  const brandRules = data.brandRules ?? NO_BRANDS;
  const waiting = useWaiting(brandRules, rules, release);
  const unfinished = brandRules.filter((b) => b.status === 'draft');
  const brands = brandRules.filter((b) => b.status === (retired ? 'retired' : 'active'));
  const shown = productRules(rules).filter((r) => (r.status === 'retired') === retired);
  const stored = (text: string, gone = false) => {
    setNotice({ text, done: true });
    if (gone) window.scrollTo({ top: 0 });
  };
  // Said up here, since what it was about can be gone from its card once that's loaded again.
  const attempt: Attempt = async (work) => {
    try {
      await work();
    } catch (e) {
      if (e instanceof ApiError && (e.changed || e.gone || e.refused)) {
        setNotice({ text: e.message, done: false });
        window.scrollTo({ top: 0 });
        await reload();
      }
      throw e;
    }
  };
  const write = (next: Writing) => {
    setNotice(null);
    setWriting(next);
    window.scrollTo({ top: 0 });
  };
  return (
    <>
      <div className="page-head">
        <h1>Brand &amp; product rules</h1>
        <p className="muted">
          Verified facts: where an ingredient comes from in a product. Each diet decides what that
          means.
        </p>
      </div>
      <div className="between">
        <div className="row">
          <button
            type="button"
            className="filter"
            aria-pressed={!retired}
            onClick={() => setRetired(false)}
          >
            Active
          </button>
          <button
            type="button"
            className="filter"
            aria-pressed={retired}
            onClick={() => setRetired(true)}
          >
            Retired
          </button>
        </div>
        {writing === null && (
          <div className="row">
            {data.brandRules !== null && (
              <button
                type="button"
                className="button"
                onClick={() => write({ kind: 'brand', start: null })}
              >
                Write a brand rule
              </button>
            )}
            <button type="button" className="button" onClick={() => write({ kind: 'rule' })}>
              Write a rule
            </button>
          </div>
        )}
      </div>
      {notice !== null && (
        <p role="status" className={notice.done ? 'banner banner-ok' : 'banner'}>
          {notice.text}
        </p>
      )}
      {writing?.kind === 'brand' && (
        <WriteBrandRule
          data={data}
          start={writing.start}
          reload={reload}
          close={() => setWriting(null)}
        />
      )}
      {writing?.kind === 'carry_on' && (
        <CarryOn
          data={data}
          // As it is now: products left out by a try that stopped are its exceptions.
          brand={brandRules.find((b) => b.id === writing.brand.id) ?? writing.brand}
          reload={reload}
          close={() => setWriting(null)}
        />
      )}
      {writing?.kind === 'rule' && (
        <NewRule
          data={data}
          reload={reload}
          close={() => setWriting(null)}
          stored={async () => {
            setWriting(null);
            setRetired(false);
            setNotice({ text: 'Stored. Phones get it once you publish it.', done: true });
            await reload();
          }}
        />
      )}
      <Publish data={data} say={(text, done) => setNotice({ text, done })} reload={reload} />
      {/* The one being written or carried on with is open above. */}
      {writing === null &&
        !retired &&
        unfinished.map((brand) => (
          <UnfinishedCard
            key={brand.id}
            brand={brand}
            data={data}
            carryOn={() => write({ kind: 'carry_on', brand })}
            attempt={attempt}
            stored={stored}
            reload={reload}
          />
        ))}
      {data.brandRules !== null && (
        <>
          <h2>Brand rules</h2>
          <p className="muted">
            What a maker or a certifier says about a whole brand, and the products it covers. Each
            is checked against its own list.
          </p>
          {brands.length === 0 && (
            <p className="empty">
              {retired ? 'No brand rule has been retired.' : 'No brand rules yet.'}
            </p>
          )}
          {brands.map((brand) => (
            <BrandRuleCard
              key={brand.id}
              brand={brand}
              data={data}
              waiting={waiting.get(brand.id) ?? null}
              unpublished={unpublished.brands.get(brand.id) ?? 0}
              selected={selected === brand.id}
              attempt={attempt}
              stored={stored}
              reload={reload}
            />
          ))}
          <h2>Product rules</h2>
        </>
      )}
      {shown.length === 0 && (
        <p className="empty">{retired ? 'No rule has been retired.' : 'No rules yet.'}</p>
      )}
      {shown.map((rule) => (
        <RuleCard
          key={rule.id}
          rule={rule}
          data={data}
          unpublished={unpublished.rules.has(rule.id)}
          writeBrandRule={
            data.brandRules === null || writing !== null
              ? null
              : (start) => write({ kind: 'brand', start })
          }
          stored={stored}
          reload={reload}
        />
      ))}
    </>
  );
}

function RuleCard({
  rule,
  data,
  unpublished,
  writeBrandRule,
  stored,
  reload,
}: {
  rule: RuleRow;
  data: AdminData;
  unpublished: boolean;
  /** Null while something else is being written. */
  writeBrandRule: ((start: ReturnType<typeof startFrom>) => void) | null;
  stored: (notice: string) => void;
  reload: () => Promise<void>;
}) {
  const [asked, setDoing] = useState<'retire' | 'more' | null>(null);
  const reusable = reusableEvidence(rule);
  const start = startFrom(rule);
  const doing = asked === 'more' && typeof reusable === 'string' ? null : asked;
  const retiring = doing === 'retire';
  const names = namesFrom(data.release.knowledgeBase);
  const within =
    rule.within_ingredient_id === null
      ? ''
      : ` (in ${names.inSentence(rule.within_ingredient_id)})`;
  const stale = rule.labels.filter((l) => l.current_fingerprint !== l.fingerprint);
  const { evidence } = rule;
  return (
    <section className="card">
      <div className="between">
        <h2 className="wrap">
          {names.entry(rule.ingredient_id)}
          {within}
        </h2>
        <span className="row">
          {rule.status === 'active' && stale.length > 0 && <Pill tone="new">List changed</Pill>}
          {unpublished && <Pill tone="new">Not published</Pill>}
          <Pill tone={rule.status === 'active' ? 'safer' : 'neutral'}>
            {{ active: 'Active', draft: 'Draft', retired: 'Retired' }[rule.status]}
          </Pill>
        </span>
      </div>
      <Facts
        rows={[
          {
            label: 'Scope',
            value: `${SCOPES[rule.scope]}: ${rule.scope === 'product' ? productTitle(rule.product, rule.scope_id) : rule.scope_id} (${rule.market})`,
          },
          { label: 'Fact', value: `Comes from ${saidBy(rule, data.release.knowledgeBase)}` },
          {
            label: 'Evidence',
            value: (
              <span className="stack">
                <span>
                  {KINDS[rule.evidence_kind]}, {dayMonthYear(rule.evidence_date)}
                </span>
                {evidence?.note && <span className="wrap">“{evidence.note}”</span>}
                {evidence?.link && <ShopperLink link={evidence.link} />}
                {evidence?.file_path && (
                  <Photo
                    bucket="evidence-photos"
                    path={evidence.file_path}
                    alt="The photo behind this rule"
                  />
                )}
                {!evidence && <span className="muted">Nothing is linked to it.</span>}
              </span>
            ),
          },
          {
            label: 'Checked',
            value:
              rule.labels.length === 0
                ? 'Against no list'
                : rule.labels
                    .map(
                      (l) =>
                        `${dayMonthYear(l.checked_at)}${l.current_fingerprint === l.fingerprint ? '' : ', against an older list'}`,
                    )
                    .join('; '),
          },
        ]}
      />
      {rule.status === 'active' && stale.length > 0 && (
        <p>
          It doesn’t count until it’s checked again, in <a href="#changes">Label changes</a>.
        </p>
      )}
      <div className="row">
        {rule.submission_id !== null && (
          <a href={`#queue/${rule.submission_id}`}>The suggestion it came from</a>
        )}
        {rule.status === 'active' && doing === null && (
          <>
            {start !== null && writeBrandRule !== null && (
              <button
                type="button"
                className="button button-small"
                onClick={() => writeBrandRule(start)}
              >
                Write a brand rule from it
              </button>
            )}
            {typeof reusable !== 'string' && (
              <button
                type="button"
                className="button button-small"
                onClick={() => setDoing('more')}
              >
                Use it for more products
              </button>
            )}
            <button
              type="button"
              className="button button-small button-danger"
              onClick={() => setDoing('retire')}
            >
              Retire
            </button>
          </>
        )}
      </div>
      {doing === 'more' && typeof reusable !== 'string' && (
        <MoreProducts
          rule={rule}
          evidence={reusable}
          data={data}
          canWriteBrandRule={start !== null && writeBrandRule !== null}
          close={() => setDoing(null)}
          stored={stored}
          reload={reload}
        />
      )}
      {retiring && (
        <NoteForm
          label="Why it’s retired"
          hint="It stops counting on phones once you publish."
          action="Retire the rule"
          danger
          run={async (note) => {
            await retireRule(rule.id, note);
            await reload();
            setDoing(null);
          }}
          cancel={() => setDoing(null)}
        />
      )}
    </section>
  );
}
