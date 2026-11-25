import { useMemo, useState } from 'react';
import { namesFrom, type ApprovalRule } from '@isitfoods/engine';
import { addRule, lookUp, searchProducts, type SentApproval } from '../api/client.ts';
import type { FoundProduct, Lookup } from '../api/types.ts';
import type { AdminData } from '../App.tsx';
import { CurrentList, Facts, Problem, useAction } from '../components/pieces.tsx';
import { RuleEditor } from '../components/RuleEditor.tsx';
import { listOrigin, printedBarcode, todayUtc } from '../model/format.ts';
import {
  activeRulesFor,
  blankRules,
  claimTags,
  foundOnce,
  readSearch,
  waitingFor,
} from '../model/products.ts';
import { productTitle, suggestionTitle } from '../model/queue.ts';
import { readProduct } from '../model/review.ts';

/** A rule without a suggestion: find the product, then write it on evidence of the owner's own. */
export function NewRule({
  data,
  reload,
  close,
  stored,
}: {
  data: AdminData;
  reload: () => Promise<void>;
  close: () => void;
  stored: () => Promise<void>;
}) {
  const [typed, setTyped] = useState('');
  const [found, setFound] = useState<FoundProduct[] | null>(null);
  const [lookup, setLookup] = useState<Lookup | null>(null);
  // Each time it's looked up, so a form that was open starts again.
  const [look, setLook] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  // Until it's known how storing went, nothing here can be closed or pointed at another product.
  const [storing, setStoring] = useState(false);
  const { busy: looking, error, go } = useAction();
  const busy = looking || storing;

  const open = async (barcode: string) => {
    const answer = await lookUp(barcode);
    if (!answer.found) {
      setLookup(null);
      setNotice(`Barcode ${printedBarcode(barcode)} isn’t in our data.`);
      return;
    }
    setLookup(answer);
    setLook((n) => n + 1);
  };
  const search = async () => {
    setNotice(null);
    setLookup(null);
    setFound(null);
    const wanted = readSearch(typed);
    switch (wanted.kind) {
      case 'problem':
        setNotice(wanted.text);
        return;
      case 'barcode':
        return open(wanted.barcode);
      case 'name':
        setFound(foundOnce(await searchProducts(wanted.text)));
    }
  };

  return (
    <section className="card">
      <div className="between">
        <h2>Write a rule</h2>
        <button type="button" className="button button-small" disabled={busy} onClick={close}>
          Close
        </button>
      </div>
      <p className="muted">
        For one product, on evidence you found yourself. A shopper’s suggestion is approved in the
        review queue instead, so its evidence stays with it.
      </p>
      <form
        className="row"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) void go(search);
        }}
      >
        <input
          className="input"
          style={{ flex: '1 1 260px', width: 'auto' }}
          aria-label="The product’s barcode or name"
          placeholder="Barcode or name"
          value={typed}
          maxLength={200}
          onChange={(event) => setTyped(event.target.value)}
        />
        <button type="submit" className="button button-primary" disabled={busy}>
          {looking ? 'Looking…' : 'Find it'}
        </button>
      </form>
      <Problem text={error} />
      {notice !== null && (
        <p role="status" className="banner">
          {notice}
        </p>
      )}
      {found !== null && lookup === null && (
        <Results
          found={found}
          busy={busy}
          choose={(barcode) =>
            void go(async () => {
              setNotice(null);
              await open(barcode);
            })
          }
        />
      )}
      {lookup !== null && (
        <Chosen
          key={`${lookup.barcode}/${look}`}
          lookup={lookup}
          data={data}
          store={async (rules, sent) => {
            setStoring(true);
            try {
              await addRule(lookup.barcode, rules, sent);
            } finally {
              setStoring(false);
            }
            await stored();
          }}
          cancel={(changed) => {
            setLookup(null);
            setNotice(changed);
            if (changed === null) return;
            void go(async () => {
              await Promise.all([open(lookup.barcode), reload()]);
            });
          }}
        />
      )}
    </section>
  );
}

function Results({
  found,
  busy,
  choose,
}: {
  found: FoundProduct[];
  busy: boolean;
  choose: (barcode: string) => void;
}) {
  if (found.length === 0) return <p className="empty">No product with that name.</p>;
  return (
    <div className="stack">
      {found.map((f) => (
        <button
          key={f.barcode}
          type="button"
          className="queue-card"
          disabled={busy}
          onClick={() => choose(f.barcode)}
        >
          <span className="queue-card-title">{productTitle(f, f.barcode)}</span>
          <span className="queue-card-product">
            {[f.size, ...claimTags(f.claims), `Barcode ${printedBarcode(f.barcode)}`]
              .filter(Boolean)
              .join(' · ')}
          </span>
          <span className="small muted">
            {f.source !== null && f.source_date !== null
              ? listOrigin(f.source, f.source_date)
              : 'No ingredient list'}
          </span>
        </button>
      ))}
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
    </div>
  );
}

/** The product, everything that tells it from its look-alikes, and the rule for it. */
function Chosen({
  lookup,
  data,
  store,
  cancel,
}: {
  lookup: Lookup;
  data: AdminData;
  store: (rules: ApprovalRule[], sent: SentApproval) => Promise<void>;
  cancel: (changed: string | null) => void;
}) {
  const { release } = data;
  const kb = release.knowledgeBase;
  const names = namesFrom(kb);
  const product = useMemo(() => readProduct(lookup, data.rules, kb), [lookup, data.rules, kb]);
  const active = activeRulesFor(data.rules, lookup.barcode);
  const waiting = waitingFor(data.queue, lookup.barcode);
  const claims = claimTags(lookup.product?.claims ?? null);
  return (
    <div className="stack" style={{ gap: 14 }}>
      <h3 className="wrap">{productTitle(lookup.product, lookup.barcode)}</h3>
      <Facts
        rows={[
          { label: 'Barcode', value: printedBarcode(lookup.barcode) },
          { label: 'Size', value: lookup.product?.size ?? 'Not in our data' },
          ...(claims.length > 0 ? [{ label: 'On the package', value: claims.join(', ') }] : []),
        ]}
      />
      <p className="banner">
        Match the barcode with the package or page your evidence is about. A look-alike, another
        flavor or another size can have another recipe.
      </p>
      <CurrentList lookup={lookup} />
      {active.length > 0 && (
        <div className="stack">
          <span className="label">Rules it has</span>
          <ul className="stack">
            {active.map((r) => (
              <li key={r.id} className="wrap">
                {names.entry(r.ingredient_id)}
                {r.within_ingredient_id !== null &&
                  ` (in ${names.inSentence(r.within_ingredient_id)})`}
                : {names.sources(r.comes_from)}
                {r.labels.some((l) => l.current_fingerprint !== l.fingerprint) &&
                  ', checked against an older list'}
              </li>
            ))}
          </ul>
        </div>
      )}
      {waiting.map((s) => (
        <p key={s.id} className="banner">
          A shopper’s suggestion about this product is waiting:{' '}
          <a href={`#queue/${s.id}`}>{suggestionTitle(s, kb)}</a>.
        </p>
      ))}
      {product === null || product.places.length === 0 ? (
        <>
          <p className="muted">
            {product === null
              ? 'There’s no rule to write: a rule is checked against the product’s list.'
              : 'There’s no rule to write: nothing on this list can come from more than one kind of place.'}
          </p>
          <div className="row">
            <button type="button" className="button" onClick={() => cancel(null)}>
              Back
            </button>
          </div>
        </>
      ) : (
        <RuleEditor
          release={release}
          product={product}
          shopperEvidence={null}
          photoShown={false}
          listChanged={false}
          existing={null}
          withoutSuggestion
          start={{ rules: blankRules(product), kind: null, date: '' }}
          action="Store the rule"
          today={todayUtc(new Date())}
          submit={store}
          cancel={cancel}
        />
      )}
    </div>
  );
}
