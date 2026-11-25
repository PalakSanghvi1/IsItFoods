import { useState } from 'react';
import { namesFrom, type EvidenceKind, type RuleScope } from '@isitfoods/engine';
import { retireRule } from '../api/client.ts';
import type { RuleRow } from '../api/types.ts';
import type { AdminData } from '../App.tsx';
import { Facts, NoteForm, Photo, Pill, ShopperLink } from '../components/pieces.tsx';
import { dayMonthYear } from '../model/format.ts';
import { reusableEvidence } from '../model/more.ts';
import { publication } from '../model/publication.ts';
import { productTitle } from '../model/queue.ts';
import { MoreProducts } from './MoreProducts.tsx';
import { NewRule } from './NewRule.tsx';
import { Publish } from './Publish.tsx';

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

export function Rules({ data, reload }: { data: AdminData; reload: () => Promise<void> }) {
  const [retired, setRetired] = useState(false);
  const [writing, setWriting] = useState(false);
  const [notice, setNotice] = useState<{ text: string; done: boolean } | null>(null);
  const { toAdd, toChange } = publication(data.rules, data.release.rules);
  const shown = data.rules.filter((r) => (r.status === 'retired') === retired);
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
        {!writing && (
          <button
            type="button"
            className="button"
            onClick={() => {
              setNotice(null);
              setWriting(true);
            }}
          >
            Write a rule
          </button>
        )}
      </div>
      {notice !== null && (
        <p role="status" className={notice.done ? 'banner banner-ok' : 'banner'}>
          {notice.text}
        </p>
      )}
      {writing && (
        <NewRule
          data={data}
          reload={reload}
          close={() => setWriting(false)}
          stored={async () => {
            setWriting(false);
            setRetired(false);
            setNotice({ text: 'Stored. Phones get it once you publish it.', done: true });
            await reload();
          }}
        />
      )}
      <Publish data={data} say={(text, done) => setNotice({ text, done })} reload={reload} />
      {shown.length === 0 && (
        <p className="empty">{retired ? 'No rule has been retired.' : 'No rules yet.'}</p>
      )}
      {shown.map((rule) => (
        <RuleCard
          key={rule.id}
          rule={rule}
          data={data}
          unpublished={toAdd.includes(rule.id) || toChange.includes(rule.id)}
          stored={(text) => setNotice({ text, done: true })}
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
  stored,
  reload,
}: {
  rule: RuleRow;
  data: AdminData;
  unpublished: boolean;
  stored: (notice: string) => void;
  reload: () => Promise<void>;
}) {
  const [asked, setDoing] = useState<'retire' | 'more' | null>(null);
  const reusable = reusableEvidence(rule);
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
          { label: 'Fact', value: `Comes from ${names.sources(rule.comes_from)}` },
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
