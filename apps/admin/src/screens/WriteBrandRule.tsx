import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { BRAND_RULE_EVIDENCE_KINDS, contentHash } from '@isitfoods/engine';
import { brandNames, brandRuleDrafts, MOST_NAMES } from '../api/client.ts';
import type { BrandName, BrandRuleRow } from '../api/types.ts';
import type { AdminData } from '../App.tsx';
import {
  exceptionName,
  loadBrandProducts,
  productCount,
  showFromTop,
  spotName,
  StatedFacts,
  turns,
} from '../components/brand-pieces.tsx';
import { Problem, useAction } from '../components/pieces.tsx';
import { EvidenceFields, Sources } from '../components/RuleEditor.tsx';
import { makerChoices, nameChoices, withFound, type Choice } from '../model/brand-names.ts';
import {
  asException,
  BLANK,
  brandSpots,
  keptOut,
  printedName,
  readProducts,
  sentException,
  spotKey,
  stated as readStated,
  storedRule,
  type BrandProductRead,
  type Typed,
  type TypedException,
} from '../model/brand-rule.ts';
import { newRun, type Done } from '../model/brand-run.ts';
import { todayUtc } from '../model/format.ts';
import { inTurns, NotWanted } from '../model/in-turns.ts';
import { BrandProducts, NotCovered, type Looked } from './BrandProducts.tsx';

const NOTHING_LOOKED: Looked = { ticks: null, seen: new Map() };
const newId = () => crypto.randomUUID();

/** One maker's statement about a whole brand, and the products it covers. */
export function WriteBrandRule({
  data,
  start,
  reload,
  close,
}: {
  data: AdminData;
  /** Started from a product's rule: what it says, and the brand to look for. */
  start: { search: string; typed: Typed } | null;
  reload: () => Promise<void>;
  close: () => void;
}) {
  const kb = data.release.knowledgeBase;
  const today = todayUtc(new Date());
  const [typed, setTyped] = useState<Typed>(start?.typed ?? BLANK);
  const [rows, setRows] = useState<BrandName[] | null>(null);
  const [looking, setLooking] = useState(false);
  // The approval, kept while they go back to change what the brand rule says.
  const [run] = useState(() => newRun(null, newId));
  const [looked, setLooked] = useState(NOTHING_LOOKED);
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const change = (next: Partial<Typed>) => setTyped((t) => ({ ...t, ...next }));
  const loadProducts = useBrandProducts(data);

  // Only makers of the ticked names count, so unticking a name takes its makers with it.
  const makers = useMemo(
    () => makerChoices(rows ?? [], new Set(typed.brandTexts)),
    [rows, typed.brandTexts],
  );
  const brandOwners = useMemo(
    () => typed.brandOwners.filter((m) => makers.makers.some((c) => c.text === m)),
    [typed.brandOwners, makers],
  );
  const read = useMemo(
    () => readStated({ ...typed, brandOwners }, kb, today),
    [typed, brandOwners, kb, today],
  );
  const { found } = loadProducts;
  const products = found?.names === sameNames(typed.brandTexts) ? found.products : null;
  const spots = useMemo(
    () => brandSpots(products ?? [], { brandTexts: typed.brandTexts, brandOwners }, kb),
    [products, typed.brandTexts, brandOwners, kb],
  );

  const find = async () => {
    const all = await loadProducts.load(typed.brandTexts);
    if (all === null) return;
    setTyped((t) => (t.name.trim() === '' ? { ...t, name: printedName(all) } : t));
  };
  // Once any of it is stored, what it says can't change: only its products can be carried on with.
  const fixed = running || run.brandRuleId !== null;
  // As it's stored, once it is: products left out by a try that stopped are its exceptions now.
  const row = data.brandRules?.find((b) => b.id === run.brandRuleId);
  const stored = useMemo(() => (row ? storedRule(row) : null), [row]);
  const shut = () => {
    // What was stored before it stopped has a card of its own, also when that answer was lost.
    if (run.written !== null && done === null) void reload();
    close();
  };

  const card = useRef<HTMLElement>(null);
  const step = done !== null ? 'done' : looking ? 'products' : 'says';
  const before = useRef(step);
  useEffect(() => {
    // Each step starts at its top, wherever the last one ended.
    if (before.current !== step) showFromTop(card.current);
    before.current = step;
  }, [step]);

  if (done !== null) {
    return (
      <Approved
        card={card}
        done={done}
        name={'stated' in read ? read.stated.name : typed.name}
        products={products ?? []}
        close={close}
      />
    );
  }
  if (looking && 'stated' in read && products !== null) {
    const { stated, exceptions } = read;
    return (
      <section className="card" ref={card}>
        <div className="between">
          <h2 className="wrap">
            {stated.name}: {spotName(stated.rule.ingredient, stated.rule.within, kb)}
          </h2>
          <div className="row">
            {!fixed && (
              <button
                type="button"
                className="button button-small"
                onClick={() => setLooking(false)}
              >
                Change what it says
              </button>
            )}
            <button type="button" className="button button-small" disabled={running} onClick={shut}>
              Close
            </button>
          </div>
        </div>
        <StatedFacts
          stated={stated}
          kb={kb}
          more={
            stated.rule.exceptions.length > 0
              ? [
                  {
                    label: 'Exceptions',
                    value: stated.rule.exceptions.map((x) => exceptionName(x, products)).join('; '),
                  },
                ]
              : []
          }
        />
        <Problem text={loadProducts.error} />
        <BrandProducts
          data={data}
          stated={stored ?? stated}
          exceptions={exceptions}
          products={products}
          reading={loadProducts.reading}
          run={run}
          looked={looked}
          setLooked={setLooked}
          setRunning={setRunning}
          reload={reload}
          refresh={async () => {
            await Promise.all([reload(), find()]);
          }}
          done={async (result) => {
            setDone(result);
            await reload();
          }}
        />
      </section>
    );
  }

  return (
    <section className="card growing" ref={card}>
      <div className="between">
        <h2>Write a brand rule</h2>
        <button type="button" className="button button-small" onClick={shut}>
          Close
        </button>
      </div>
      <p className="muted">
        For what a maker or a certifier says about a whole brand. You write it once, look through
        the products it takes in, and approve them together. Each is checked against its own list.
      </p>

      {start !== null && (
        <p className="banner">
          Started from a product’s rule: what it says and its evidence are filled in below, once
          you’ve found the brand’s products. That product keeps its own rule.
        </p>
      )}

      <div className="panel">
        <h3>The brand</h3>
        <FindNames
          start={start?.search ?? ''}
          rows={rows}
          ticked={typed.brandTexts}
          found={(more) => setRows((r) => withFound(r ?? [], more, new Set(typed.brandTexts)))}
        />
        {rows !== null && rows.length > 0 && (
          <>
            <Choices
              legend="Its names, as our data prints them"
              hint="Tick only this brand’s. A name that looks like it is often another company’s."
              choices={nameChoices(rows)}
              ticked={typed.brandTexts}
              change={(brandTexts) => change({ brandTexts })}
            />
            {typed.brandTexts.length > 0 && makers.makers.length > 0 && (
              <Choices
                legend="Its makers, as USDA names them"
                hint="Two makers can share a brand’s name, so check that the products are this brand’s."
                choices={makers.makers}
                ticked={brandOwners}
                change={(next) => change({ brandOwners: next })}
              />
            )}
            {typed.brandTexts.length > 0 && makers.unnamed > 0 && (
              <p className="small muted">
                {makers.makers.length > 0
                  ? 'Our data names no maker for '
                  : 'No maker is named for '}
                {productCount(makers.unnamed)} with{' '}
                {makers.makers.length > 0 ? 'these' : 'the ticked'} names. They’re taken in too, and
                you’ll see each one.
              </p>
            )}
          </>
        )}
        {typed.brandTexts.length > 0 && products === null && (
          <div className="row">
            <button
              type="button"
              className="button button-primary"
              disabled={loadProducts.soFar !== null}
              onClick={() => void find()}
            >
              {loadProducts.soFar === null
                ? 'Find its products'
                : `Finding them… ${loadProducts.soFar} so far`}
            </button>
          </div>
        )}
        <Problem text={loadProducts.error} />
        {products !== null && (
          <p role="status">
            Found {productCount(products.length)} with{' '}
            {typed.brandTexts.length === 1 ? 'this name' : 'these names'},{' '}
            {products.filter((p) => p.read.list !== null).length} of them with an ingredient list.
          </p>
        )}
      </div>

      {products !== null && (
        <>
          <div className="panel">
            <h3>What the evidence says</h3>
            <label className="field">
              <span>The brand’s name, for its card</span>
              <input
                className="input"
                value={typed.name}
                maxLength={200}
                onChange={(event) => change({ name: event.target.value })}
              />
            </label>
            <SpotField
              spots={spots}
              typed={typed}
              kb={kb}
              change={(spot) =>
                change({
                  spot,
                  ...(spot?.ingredient === typed.spot?.ingredient
                    ? { comesFrom: typed.comesFrom, usesAll: typed.usesAll }
                    : { comesFrom: [], usesAll: false }),
                })
              }
            />
            {typed.spot !== null && (
              <Sources
                ingredient={typed.spot.ingredient}
                comesFrom={typed.comesFrom}
                usesAll={typed.usesAll}
                kb={kb}
                change={(comesFrom, usesAll) =>
                  change({ comesFrom, usesAll: usesAll && comesFrom.length > 1 })
                }
              />
            )}
          </div>

          <div className="stack">
            <EvidenceFields
              kinds={BRAND_RULE_EVIDENCE_KINDS}
              kind={typed.evidence.kind}
              setKind={(kind) => change({ evidence: { ...typed.evidence, kind } })}
              date={typed.evidence.date}
              setDate={(date) => change({ evidence: { ...typed.evidence, date } })}
              today={today}
              choice={false}
              theirs={false}
              useOwn
              setUseOwn={() => undefined}
              own={typed.evidence}
              setOwn={(own) => change({ evidence: { ...typed.evidence, ...own } })}
            />
            <p className="small muted">
              What someone at the company told you counts as a statement from the maker. Say who,
              and how, in the note.
            </p>
          </div>

          <Exceptions
            typed={typed.exceptions}
            change={(exceptions) => change({ exceptions })}
            products={products}
            names={{ brandTexts: typed.brandTexts, brandOwners }}
          />

          {read.problems.length > 0 && (
            <ul className="stack" aria-label="What’s missing">
              {read.problems.map((p) => (
                <li key={p} className="banner">
                  {p}
                </li>
              ))}
            </ul>
          )}
          <div className="row">
            <button
              type="button"
              className="button button-primary"
              disabled={read.problems.length > 0}
              onClick={() => setLooking(true)}
            >
              See the products it takes in
            </button>
            <span className="small muted">Nothing is stored until you approve them.</span>
          </div>
        </>
      )}
    </section>
  );
}

/** A brand rule whose approval stopped before its products counted: what's left of it to do. */
export function CarryOn({
  data,
  brand,
  reload,
  close,
}: {
  data: AdminData;
  brand: BrandRuleRow;
  reload: () => Promise<void>;
  close: () => void;
}) {
  const kb = data.release.knowledgeBase;
  const stated = useMemo(() => storedRule(brand), [brand]);
  const [run] = useState(() => newRun(brand.id, newId));
  const [looked, setLooked] = useState(NOTHING_LOOKED);
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const [left, setLeft] = useState<{ barcode: string; key: string }[] | null>(null);
  const loadProducts = useBrandProducts(data);
  const products = loadProducts.found?.products ?? null;
  const { error, go } = useAction();

  const find = () => loadProducts.load(brand.brand_texts);
  const open = () =>
    go(async () => {
      const [drafts] = await Promise.all([brandRuleDrafts(brand.id), find()]);
      setLeft(drafts);
    });
  const opened = useRef(false);
  useEffect(
    () => () => {
      // Leaving gives up on loading them, so coming back starts again.
      opened.current = false;
    },
    [],
  );
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    void open();
  });

  if (done !== null) {
    return <Approved done={done} name={brand.name} products={products ?? []} close={close} />;
  }
  return (
    <section className="card">
      <div className="between">
        <h2 className="wrap">
          {brand.name}: {spotName(brand.ingredient_id, brand.within_ingredient_id, kb)}
        </h2>
        <button
          type="button"
          className="button button-small"
          disabled={running}
          onClick={() => {
            void reload();
            close();
          }}
        >
          Close
        </button>
      </div>
      <StatedFacts
        stated={stated}
        kb={kb}
        more={[
          ...(stated.rule.exceptions.length > 0
            ? [{ label: 'Exceptions', value: String(stated.rule.exceptions.length) }]
            : []),
        ]}
      />
      {left !== null && (
        <p className="banner">
          {left.length === 0
            ? 'It stopped before any product was stored.'
            : `It stopped with ${productCount(left.length)} stored. They’re ticked below if they’re still as you approved them.`}{' '}
          Nothing counts until you approve them here.
        </p>
      )}
      <Problem text={error ?? loadProducts.error} />
      {(error !== null || loadProducts.error !== null) && (
        <div className="row">
          <button type="button" className="button" onClick={() => void open()}>
            Try again
          </button>
        </div>
      )}
      {left === null || products === null ? (
        error === null &&
        loadProducts.error === null && (
          <p className="muted" role="status">
            Finding its products… {loadProducts.soFar ?? 0} so far
          </p>
        )
      ) : (
        <BrandProducts
          data={data}
          stated={stated}
          exceptions={[]}
          products={products}
          reading={loadProducts.reading}
          drafts={left}
          run={run}
          looked={looked}
          setLooked={setLooked}
          setRunning={setRunning}
          reload={reload}
          refresh={async () => {
            await Promise.all([reload(), find()]);
          }}
          done={async (result) => {
            setDone(result);
            await reload();
          }}
        />
      )}
    </section>
  );
}

/** What came of an approval. */
function Approved({
  card,
  done,
  name,
  products,
  close,
}: {
  card?: RefObject<HTMLElement | null>;
  done: Done;
  name: string;
  products: readonly BrandProductRead[];
  close: () => void;
}) {
  return (
    <section className="card" ref={card}>
      <div className="between">
        <h2 className="wrap">{name}</h2>
        <button type="button" className="button button-small" onClick={close}>
          Close
        </button>
      </div>
      {done.covered > 0 ? (
        <p role="status" className="banner banner-ok">
          Stored. It covers {productCount(done.covered)}. Phones get them once you publish.
        </p>
      ) : (
        <p role="status" className="banner">
          The brand rule is stored and in use, but it covers 0 products, for the reasons below. To
          try again, retire it on its card and write it again.
        </p>
      )}
      {done.not.length > 0 && (
        <NotCovered not={done.not} titles={new Map(products.map((p) => [p.barcode, p.title]))} />
      )}
    </section>
  );
}

/** The same for the same names, in whatever order they were ticked. */
const sameNames = (names: readonly string[]) => JSON.stringify([...names].sort());

/**
 * A brand's products, with their lists read by the ingredient database in use. One load at a time:
 * another, or leaving, gives up on the last.
 */
function useBrandProducts(data: AdminData) {
  const kb = data.release.knowledgeBase;
  // Each load of the page's data has its own copy of it, mostly the same one.
  const version = useMemo(() => contentHash(JSON.stringify(kb)), [kb]);
  const [found, setFound] = useState<{
    names: string;
    /** The ingredient database that read their lists. */
    readWith: string;
    products: BrandProductRead[];
  } | null>(null);
  const [soFar, setSoFar] = useState<number | null>(null);
  const { error, go } = useAction();
  const asked = useRef(0);
  useEffect(
    () => () => {
      asked.current++;
    },
    [],
  );
  // Read with another one, they'd be judged unlike the function does, and refused as changed.
  const reading = found !== null && found.readWith !== version;
  useEffect(() => {
    if (found === null || found.readWith === version) return;
    let gone = false;
    const again = async () => {
      try {
        const products = await inTurns(
          found.products,
          (p) => readProducts([p.facts], kb)[0]!,
          turns(() => gone),
        );
        if (!gone) setFound({ ...found, readWith: version, products });
      } catch (e) {
        if (!(e instanceof NotWanted)) throw e;
      }
    };
    void again();
    return () => {
      gone = true;
    };
  }, [found, version, kb]);
  const load = async (names: readonly string[]): Promise<BrandProductRead[] | null> => {
    const mine = ++asked.current;
    const stopped = () => mine !== asked.current;
    let all: BrandProductRead[] | null = null;
    setSoFar(0);
    await go(async () => {
      try {
        all = await loadBrandProducts(names, kb, {
          loaded: (n) => {
            if (!stopped()) setSoFar(n);
          },
          stopped,
        });
      } catch (e) {
        if (!(e instanceof NotWanted)) throw e;
      }
    });
    if (stopped()) return null;
    setSoFar(null);
    if (all !== null) setFound({ names: sameNames(names), readWith: version, products: all });
    return all;
  };
  return { found, reading, soFar, error, load };
}

function FindNames({
  start,
  rows,
  ticked,
  found,
}: {
  start: string;
  rows: readonly BrandName[] | null;
  ticked: readonly string[];
  found: (rows: BrandName[]) => void;
}) {
  const [typed, setTyped] = useState(start);
  const [cut, setCut] = useState(false);
  const { busy, error, go } = useAction();
  const find = () =>
    go(async () => {
      const more = await brandNames(typed);
      found(more);
      setCut(more.length >= MOST_NAMES);
    });
  // Started from a product's rule, which says the brand: looked for at once.
  const looked = useRef(start === '');
  useEffect(() => {
    if (looked.current) return;
    looked.current = true;
    void find();
  });
  return (
    <>
      <form
        className="row"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) void find();
        }}
      >
        <input
          className="input"
          style={{ flex: '1 1 260px', width: 'auto' }}
          aria-label="The brand’s name"
          placeholder="The brand’s name"
          value={typed}
          maxLength={200}
          onChange={(event) => setTyped(event.target.value)}
        />
        <button
          type="submit"
          className={rows === null ? 'button button-primary' : 'button'}
          disabled={busy || typed.trim() === ''}
        >
          {busy ? 'Looking…' : rows === null ? 'Find it' : 'Find more'}
        </button>
      </form>
      {rows !== null && ticked.length > 0 && (
        <p className="small muted">
          Another spelling of it? Search for that too: what you’ve ticked stays.
        </p>
      )}
      <Problem text={error} />
      {rows?.length === 0 && <p className="empty">No brand in our data has that name.</p>}
      {cut && (
        <p className="banner">
          Only the {MOST_NAMES} names and makers with the most products are shown. If one of the
          brand’s is missing, type more of its name.
        </p>
      )}
    </>
  );
}

const MOST_SHOWN = 12;

/** Names or makers to tick, with how many products each has and a few of them. */
function Choices({
  legend,
  hint,
  choices,
  ticked,
  change,
}: {
  legend: string;
  hint: string;
  choices: readonly Choice[];
  ticked: readonly string[];
  change: (ticked: string[]) => void;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? choices : choices.filter((c, i) => i < MOST_SHOWN || ticked.includes(c.text));
  return (
    <fieldset>
      <legend>{legend}</legend>
      <p className="small muted">{hint}</p>
      {shown.map((c) => (
        <label key={c.text} className="option">
          <input
            type="checkbox"
            checked={ticked.includes(c.text)}
            onChange={(event) =>
              change(
                event.target.checked ? [...ticked, c.text] : ticked.filter((t) => t !== c.text),
              )
            }
          />
          <span className="wrap">
            <strong>{c.text}</strong> · {productCount(c.products)}
            {c.examples.length > 0 && (
              <>
                <br />
                <span className="small muted">Like {c.examples.join('; ')}</span>
              </>
            )}
          </span>
        </label>
      ))}
      {shown.length < choices.length && (
        <div>
          <button type="button" className="button button-small" onClick={() => setAll(true)}>
            Show {choices.length - shown.length} more
          </button>
        </div>
      )}
    </fieldset>
  );
}

function SpotField({
  spots,
  typed,
  kb,
  change,
}: {
  spots: ReturnType<typeof brandSpots>;
  typed: Typed;
  kb: AdminData['release']['knowledgeBase'];
  change: (spot: Typed['spot']) => void;
}) {
  const { spot } = typed;
  const value = spot === null ? '' : spotKey(spot);
  const known = spot === null || spots.some((s) => spotKey(s) === value);
  return (
    <label className="field">
      <span>The ingredient, and where it is on their lists</span>
      <select
        className="input"
        value={value}
        onChange={(event) => {
          const next = spots.find((s) => spotKey(s) === event.target.value);
          change(next ? { ingredient: next.ingredient, within: next.within } : null);
        }}
      >
        <option value="">Choose</option>
        {!known && spot !== null && (
          <option value={value}>
            {spotName(spot.ingredient, spot.within, kb)}: on none of these lists
          </option>
        )}
        {spots.map((s) => (
          <option key={spotKey(s)} value={spotKey(s)}>
            {s.name}: {productCount(s.products)}
          </option>
        ))}
      </select>
      {spots.length === 0 && (
        <span className="small muted">
          Nothing to choose: none of the products taken in has an ingredient that can come from more
          than one kind of place. Check the names and makers you ticked.
        </span>
      )}
    </label>
  );
}

const NEW_EXCEPTION: TypedException = { by: 'words', text: '', why: 'evidence', note: '' };

/** The products the evidence leaves out, or look-alikes, by words in their names or a barcode. */
function Exceptions({
  typed,
  change,
  products,
  names,
}: {
  typed: readonly TypedException[];
  change: (typed: TypedException[]) => void;
  products: readonly BrandProductRead[];
  names: { brandTexts: string[]; brandOwners: string[] };
}) {
  return (
    <div className="panel">
      <h3>Exceptions</h3>
      <p className="muted">
        Products the evidence leaves out, or that only look like the brand’s. Products you don’t
        tick in the next step are left out by themselves.
      </p>
      {typed.map((x, i) => (
        <div key={i} className="rule-box">
          <ExceptionFields
            typed={x}
            change={(next) => change(typed.map((t, j) => (j === i ? next : t)))}
          />
          <Takes typed={x} products={products} names={names} />
          <div>
            <button
              type="button"
              className="button button-small"
              onClick={() => change(typed.filter((_, j) => j !== i))}
            >
              Remove
            </button>
          </div>
        </div>
      ))}
      <div>
        <button
          type="button"
          className="button button-small"
          onClick={() => change([...typed, NEW_EXCEPTION])}
        >
          Add an exception
        </button>
      </div>
    </div>
  );
}

/** The products it would keep out, so a word that's too common shows. */
function Takes({
  typed,
  products,
  names,
}: {
  typed: TypedException;
  products: readonly BrandProductRead[];
  names: { brandTexts: string[]; brandOwners: string[] };
}) {
  // Its note can still be missing.
  const sent = sentException({ ...typed, note: typed.note.trim() || 'x' });
  if (typeof sent === 'string') return null;
  const out = keptOut(sent, products, names);
  if (out.length === 0) return <p className="small muted">It’s about none of these products.</p>;
  return (
    <details className="small">
      <summary>
        {'words' in sent ? exceptionName(asException(sent)) : 'This barcode'}: keeps out{' '}
        {productCount(out.length)}
      </summary>
      <ul>
        {out.map((p) => (
          <li key={p.barcode} className="wrap">
            {p.title}
          </li>
        ))}
      </ul>
    </details>
  );
}

export function ExceptionFields({
  typed,
  change,
}: {
  typed: TypedException;
  change: (typed: TypedException) => void;
}) {
  return (
    <div className="tiles">
      <label className="field">
        <span>Which products</span>
        <select
          className="input"
          value={typed.by}
          onChange={(event) =>
            change({ ...typed, by: event.target.value as TypedException['by'], text: '' })
          }
        >
          <option value="words">Words in the name</option>
          <option value="barcode">One barcode</option>
        </select>
      </label>
      <label className="field">
        <span>{typed.by === 'words' ? 'The words' : 'The barcode'}</span>
        <input
          className="input"
          value={typed.text}
          maxLength={200}
          inputMode={typed.by === 'words' ? 'text' : 'numeric'}
          onChange={(event) => change({ ...typed, text: event.target.value })}
        />
      </label>
      <label className="field">
        <span>Why</span>
        <select
          className="input"
          value={typed.why}
          onChange={(event) =>
            change({ ...typed, why: event.target.value as TypedException['why'] })
          }
        >
          <option value="evidence">The evidence leaves it out</option>
          <option value="look_alike">It isn’t this brand’s</option>
        </select>
      </label>
      <label className="field">
        <span>Note</span>
        <input
          className="input"
          value={typed.note}
          maxLength={2000}
          onChange={(event) => change({ ...typed, note: event.target.value })}
        />
      </label>
    </div>
  );
}
