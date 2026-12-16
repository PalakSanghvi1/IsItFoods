import { useEffect, useMemo, useRef, useState } from 'react';
import { printedBarcode } from '@isitfoods/engine';
import { addRule, ApiError, brandProducts } from '../api/client.ts';
import type { BrandProducts, RuleRow } from '../api/types.ts';
import type { AdminData } from '../App.tsx';
import { messageOf, Problem, useAction } from '../components/pieces.tsx';
import { listOrigin, todayUtc } from '../model/format.ts';
import {
  candidates,
  matching,
  selectionKey,
  statements,
  type Candidate,
  type ReusedEvidence,
} from '../model/more.ts';
import { claimTags } from '../model/products.ts';

/** One rule's evidence, used for the brand's other products that it's also about. */
export function MoreProducts({
  rule,
  evidence,
  data,
  canWriteBrandRule,
  close,
  stored,
  reload,
}: {
  rule: RuleRow;
  evidence: ReusedEvidence;
  data: AdminData;
  /** The rule's card has "Write a brand rule from it". */
  canWriteBrandRule: boolean;
  close: () => void;
  stored: (notice: string) => void;
  reload: () => Promise<void>;
}) {
  const [brand, setBrand] = useState(rule.product?.brand ?? '');
  const [found, setFound] = useState<(BrandProducts & { brand: string }) | null>(null);
  const [typed, setTyped] = useState('');
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  // What's confirmed, for exactly this selection (selectionKey).
  const [saidFor, setSaidFor] = useState<string | null>(null);
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; of: number } | null>(null);
  const [refused, setRefused] = useState<{ barcode: string; title: string; why: string }[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  // One id for each product, so sending it again after a lost answer stores it once.
  const [requestIds] = useState(() => new Map<string, string>());
  const { busy: looking, error, go } = useAction();
  const busy = looking || progress !== null;
  // Leaving this screen stops the run after the product it's on, since nothing would show the rest.
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);

  const all = useMemo(
    () =>
      found === null
        ? []
        : candidates(
            rule,
            evidence,
            found.products,
            data.rules,
            data.release,
            todayUtc(new Date()),
          ),
    [found, rule, evidence, data.rules, data.release],
  );
  const ready = all.filter((c) => c.state === 'ready');
  const shown = matching(all, typed);
  const chosen = ready.filter((c) => ticked.has(c.barcode));
  const hidden = chosen.filter((c) => !shown.includes(c)).length;
  const key = selectionKey(chosen);
  const needsOpened = chosen.some((c) => c.check.needsConfirmedEvidence);
  const canStore =
    chosen.length > 0 && saidFor === key && (!needsOpened || openedFor === key) && !busy;

  const look = async () => {
    setTicked(new Set());
    setRefused([]);
    setProblem(null);
    setFound({ ...(await brandProducts(brand)), brand });
  };
  const tick = (these: readonly Candidate[], on: boolean) => {
    const next = new Set(ticked);
    for (const { barcode } of these)
      if (on) next.add(barcode);
      else next.delete(barcode);
    setTicked(next);
  };

  /** One after another, each a rule of its own that the function and the database check. */
  const store = async () => {
    const of = chosen.length;
    let done = 0;
    const not: { barcode: string; title: string; why: string }[] = [];
    setProblem(null);
    setRefused([]);
    setProgress({ done, of });
    try {
      for (const c of chosen) {
        if (left.current) break;
        const id = requestIds.get(c.barcode) ?? crypto.randomUUID();
        requestIds.set(c.barcode, id);
        try {
          await addRule(
            c.barcode,
            c.check.rules.map((r) => r.rule),
            {
              request_id: id,
              evidence,
              confirmed: c.check.rules.map((r) => r.statement),
              opened: c.check.needsConfirmedEvidence && openedFor === key,
              key: c.key,
              note: `Same evidence as the rule for ${printedBarcode(rule.scope_id)}.`,
            },
          );
          done++;
        } catch (e) {
          // Whether it was stored isn't known, or nothing more can be: stop here.
          if (!(e instanceof ApiError && e.refused)) throw e;
          // This product's own refusal, like a list that has changed: another try is another request.
          requestIds.delete(c.barcode);
          not.push({ barcode: c.barcode, title: c.title, why: e.message });
        }
        setProgress({ done: done + not.length, of });
      }
    } catch (e) {
      setProblem(
        `${messageOf(e)} It stopped after ${done} of ${of}. Store the rest again: none is stored twice.`,
      );
    }
    setRefused(not);
    // What was refused is looked at again, with its list as it is now, and confirmed again.
    setSaidFor(null);
    setOpenedFor(null);
    if (not.length > 0 && found !== null) {
      const gone = new Set(not.map((n) => n.barcode));
      setTicked(new Set([...ticked].filter((b) => !gone.has(b))));
      await brandProducts(found.brand).then(
        (again) => setFound({ ...again, brand: found.brand }),
        () => setFound(null),
      );
    }
    await reload();
    if (left.current) return;
    setProgress(null);
    if (done > 0)
      stored(
        `Stored ${done === 1 ? 'one rule' : `${done} rules`}. Phones get them once you publish.`,
      );
    if (done === of) close();
  };

  return (
    <div className="panel">
      <div className="between">
        <h3>Use it for more products</h3>
        <button type="button" className="button button-small" disabled={busy} onClick={close}>
          Close
        </button>
      </div>
      <p className="muted">
        For a few others of the brand that this evidence is about too, other sizes included. Each
        gets a rule of its own, checked against its own list, and one whose list changes later stops
        counting.
        {canWriteBrandRule &&
          ' When the evidence is about the whole brand, close this and write a brand rule from it instead.'}
      </p>
      <div className="rule-box">
        <span className="label">What the evidence says</span>
        {evidence.own.note !== '' && <p className="wrap">{evidence.own.note}</p>}
        {evidence.own.link !== '' && (
          <a href={evidence.own.link} target="_blank" rel="noopener noreferrer" className="wrap">
            {evidence.own.link}
          </a>
        )}
        <p className="small muted">
          Leave out what it doesn’t cover, like another recipe or an exception it names.
        </p>
      </div>
      <form
        className="row"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) void go(look);
        }}
      >
        <input
          className="input"
          style={{ flex: '1 1 220px', width: 'auto' }}
          aria-label="Brand, as it’s written in our data"
          value={brand}
          maxLength={200}
          disabled={progress !== null}
          onChange={(event) => setBrand(event.target.value)}
        />
        <button type="submit" className="button" disabled={busy || brand.trim() === ''}>
          {looking ? 'Looking…' : found === null ? 'Find its products' : 'Find them again'}
        </button>
      </form>
      <Problem text={error} />
      {found !== null && (
        <fieldset className="panel-fields" disabled={busy}>
          {found.more && (
            <p className="banner">
              There are more than these {found.products.length}. Only these are listed.
            </p>
          )}
          {all.length === 0 ? (
            <p className="empty">No other product of this brand has this ingredient on its list.</p>
          ) : (
            <>
              <input
                className="input"
                aria-label="Show only"
                placeholder="Show only names, sizes or barcodes with…"
                value={typed}
                maxLength={200}
                onChange={(event) => setTyped(event.target.value)}
              />
              <div className="row">
                <button
                  type="button"
                  className="button button-small"
                  onClick={() =>
                    tick(
                      shown.filter((c) => c.state === 'ready' && c.changes.length > 0),
                      true,
                    )
                  }
                >
                  Tick those whose answer changes
                </button>
                <button
                  type="button"
                  className="button button-small"
                  onClick={() => tick(ready, false)}
                >
                  Untick all
                </button>
                <span className="small muted">
                  {chosen.length} of {ready.length} ticked
                  {hidden > 0 && `, ${hidden} of them not shown here`}
                </span>
              </div>
              <ul className="stack">
                {shown.map((c) => (
                  <Product
                    key={c.barcode}
                    candidate={c}
                    ticked={ticked.has(c.barcode)}
                    tick={(on) => tick([c], on)}
                  />
                ))}
              </ul>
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
            </>
          )}
          {chosen.length > 0 && (
            <div className="rule-box">
              <h3>
                What you’ve ticked:{' '}
                {chosen.length === 1 ? '1 product' : `${chosen.length} products`}
              </h3>
              {statements(chosen).map((said) => (
                <div key={said.text} className="stack">
                  <p>{said.text}</p>
                  <ul className="small">
                    {said.of.map((c) => (
                      <li key={c.barcode}>
                        {[c.title, c.lookup.product?.size, printedBarcode(c.barcode)]
                          .filter(Boolean)
                          .join(' · ')}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
              <label className="option statement">
                <input
                  type="checkbox"
                  checked={saidFor === key}
                  onChange={(event) => setSaidFor(event.target.checked ? key : null)}
                />
                <strong>
                  The evidence says this about every one of these products, for every place named.
                </strong>
              </label>
              {needsOpened && (
                <label className="option">
                  <input
                    type="checkbox"
                    checked={openedFor === key}
                    onChange={(event) => setOpenedFor(event.target.checked ? key : null)}
                  />
                  <span>
                    It could make verdicts less strict. I opened the evidence, and it really is from
                    who it says it’s from.
                  </span>
                </label>
              )}
            </div>
          )}
        </fieldset>
      )}
      {refused.length > 0 && (
        <div className="stack">
          <span className="label">Not stored</span>
          <ul className="stack">
            {refused.map((r) => (
              <li key={r.barcode} className="banner">
                {r.title}: {r.why}
              </li>
            ))}
          </ul>
        </div>
      )}
      <Problem text={problem} />
      {(chosen.length > 0 || progress !== null) && (
        <div className="row">
          <button
            type="button"
            className="button button-primary"
            disabled={!canStore}
            onClick={() => void store()}
          >
            {progress === null
              ? `Store ${chosen.length === 1 ? 'the rule' : `${chosen.length} rules`}`
              : `Storing ${progress.done} of ${progress.of}…`}
          </button>
          {progress !== null && (
            <span className="small muted">Stay on this page until it’s done.</span>
          )}
        </div>
      )}
    </div>
  );
}

function Product({
  candidate: c,
  ticked,
  tick,
}: {
  candidate: Candidate;
  ticked: boolean;
  tick: (on: boolean) => void;
}) {
  const { product, ingredients } = c.lookup;
  return (
    <li>
      <label className="option">
        <input
          type="checkbox"
          checked={ticked && c.state === 'ready'}
          disabled={c.state !== 'ready'}
          onChange={(event) => tick(event.target.checked)}
        />
        <span className="wrap">
          {c.title}
          <span className="small muted">
            {' '}
            {[product?.size, ...claimTags(product?.claims ?? null), printedBarcode(c.barcode)]
              .filter(Boolean)
              .join(' · ')}
          </span>
          <br />
          <span className="small">
            {c.state === 'ready'
              ? c.changes.length > 0
                ? c.changes.join(', ')
                : 'No answer changes'
              : c.reason}
          </span>
        </span>
      </label>
      {ingredients && (
        <details className="small">
          <summary>{listOrigin(ingredients.source, ingredients.source_date)}</summary>
          <p className="list-text">{ingredients.text}</p>
        </details>
      )}
    </li>
  );
}
