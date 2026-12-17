import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { draftsKey } from '@isitfoods/engine';
import {
  activateMembers,
  brandRuleDrafts,
  dropBrandRuleDrafts,
  putAwayProducts,
  storeMembers,
  writeBrandRule,
} from '../api/client.ts';
import type { ExceptionWhy, SentException } from '../api/types.ts';
import type { AdminData } from '../App.tsx';
import {
  FoldedList,
  OpenFoodFactsCredit,
  Pager,
  productCount,
  ProductLine,
  showFromTop,
  useJudged,
} from '../components/brand-pieces.tsx';
import { messageOf, Problem, useAction } from '../components/pieces.tsx';
import { isShown } from '../model/brand-news.ts';
import {
  isMarked,
  judgeContext,
  marked,
  marksFromDrafts,
  notCovered,
  pageOf,
  readyOnes,
  splitStatement,
  withWords,
  type BrandProductRead,
  type Judged,
  type Marks,
  type Stated,
} from '../model/brand-rule.ts';
import {
  approvalOf,
  runApproval,
  Stopped,
  type Done,
  type NotStored,
  type Progress,
  type RunRequests,
  type RunState,
} from '../model/brand-run.ts';
import { todayUtc } from '../model/format.ts';

const REQUESTS: RunRequests = {
  write: writeBrandRule,
  store: storeMembers,
  drafts: brandRuleDrafts,
  drop: dropBrandRuleDrafts,
  activate: activateMembers,
  putAway: putAwayProducts,
};

/** What the owner has ticked and had on screen, kept while they go back to change what it says. */
export interface Looked {
  /** Null until they tick anything: then it's what a run that stopped left. */
  ticks: Marks | null;
  seen: Marks;
}

/** What covering more products with a brand rule in use needs, besides writing one (step 5.6e). */
export interface Adding {
  brandRuleId: string;
  /** "Not this one": an exception, so the product doesn't come back. */
  except: (
    product: Judged,
    why: ExceptionWhy,
    note: string,
    /** The same for each try, so one whose answer was lost is stored once. */
    requestId: string,
  ) => Promise<void>;
  /** Puts products away without covering any: they come back when their list changes. */
  putAway: (these: readonly Judged[]) => Promise<void>;
  /** Its changed products are being checked again: that changes what these are judged with. */
  wait: boolean;
}

/**
 * Every product a brand rule's names take in, what each answer becomes, and one approval for those
 * ticked. The admin-review function checks each again on its own list. For a brand rule in use
 * (`adding`), they're the new ones: those not ticked are put away rather than made exceptions.
 */
export function BrandProducts({
  data,
  stated,
  exceptions,
  products,
  reading,
  drafts = [],
  adding = null,
  run,
  looked,
  setLooked,
  setRunning,
  reload,
  refresh,
  done,
}: {
  data: AdminData;
  stated: Stated;
  exceptions: SentException[];
  products: BrandProductRead[];
  /** Their lists are being read again, with the ingredient database as it is now. */
  reading: boolean;
  /** What a run that stopped left, ticked to start with. */
  drafts?: readonly { barcode: string; key: string }[];
  /** For a brand rule in use, or null while one is being written. */
  adding?: Adding | null;
  /** How far the approval has come, kept between tries. */
  run: RunState;
  looked: Looked;
  setLooked: (change: (before: Looked) => Looked) => void;
  setRunning: (running: boolean) => void;
  /** Loads the rules again: all that's wanted once this page has been left. */
  reload: () => Promise<void>;
  /** Loads the rules and the products again, after something changed. */
  refresh: () => Promise<void>;
  done: (result: Done) => Promise<void>;
}) {
  const today = todayUtc(new Date());
  const { rules, release } = data;
  // A run that stopped has given it an id, and none of its products count yet.
  const inUse = adding?.brandRuleId ?? null;
  const context = useMemo(
    () => judgeContext(rules, inUse, release, today),
    [rules, inUse, release, today],
  );
  // While they're judged again, as after anything else is done, the last ones stay on screen with
  // what's typed beside them, and only approving waits.
  const fresh = useJudged(reading ? null : products, stated, context);
  const [last, setLast] = useState(fresh);
  if (fresh !== null && fresh !== last) setLast(fresh);
  const judged = fresh ?? last;
  const checking = fresh === null;
  const waits = checking || adding?.wait === true;
  const ready = useMemo(() => readyOnes(judged ?? []), [judged]);
  // Once it's in use, a product it covers by now, as after an approval, is nothing to look at.
  const others = useMemo(
    () => notCovered((judged ?? []).filter((j) => inUse === null || isShown(j))),
    [judged, inUse],
  );
  const ticks = useMemo(
    () => looked.ticks ?? marksFromDrafts(drafts, ready),
    [looked.ticks, drafts, ready],
  );

  const [typed, setTyped] = useState('');
  const [at, setAt] = useState(0);
  // What's confirmed, for exactly these products as they are.
  const [saidFor, setSaidFor] = useState<string | null>(null);
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [progress, setProgress] = useState<Progress | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [not, setNot] = useState<NotStored[]>([]);
  // Leaving this page stops the run: nothing starts to count that nobody sees.
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
      // They may count already: only the rules as they are now tell.
      if (run.activating !== null) void reload();
    };
  }, [run, reload]);
  // What's around it doesn't wait for a page that's gone.
  useEffect(() => () => setRunning(false), [setRunning]);

  const list = useRef<HTMLUListElement>(null);
  const shown = useMemo(() => withWords(ready, typed), [ready, typed]);
  const { items, page, of } = pageOf(shown, at);
  const onScreen = JSON.stringify(items.map((j) => [j.barcode, j.shownAs]));
  useEffect(() => {
    // What's on this page has now been looked at.
    const now = JSON.parse(onScreen) as [string, string][];
    if (now.length > 0) setLooked((l) => ({ ...l, seen: new Map([...l.seen, ...now]) }));
  }, [onScreen, setLooked]);

  const chosen = ready.filter((j) => isMarked(ticks, j));
  const leftOut = ready.filter((j) => !isMarked(ticks, j));
  const unseen = ready.filter((j) => !isMarked(looked.seen, j)).length;
  const key = `${draftsKey(chosen)}/${leftOut.map((j) => j.barcode).join()}`;
  const needsOpened = chosen.some((j) => j.needsOpened);
  const busy = progress !== null;
  // Sent, and no answer yet: only asking again tells whether it counts.
  const [unanswered, setUnanswered] = useState(false);
  const canApprove =
    chosen.length > 0 &&
    unseen === 0 &&
    saidFor === key &&
    (!needsOpened || openedFor === key) &&
    !waits &&
    !busy;

  const tick = (these: readonly Judged[], on: boolean) =>
    setLooked((l) => ({ ...l, ticks: marked(l.ticks ?? ticks, these, on) }));

  const approve = async () => {
    setProblem(null);
    setNot([]);
    setUnanswered(false);
    setProgress({ sent: 0, of: chosen.length });
    setRunning(true);
    try {
      const result = await runApproval(
        approvalOf({
          stated,
          exceptions,
          chosen,
          notTicked: leftOut,
          inUse: adding !== null,
          opened: needsOpened && openedFor === key,
          note,
        }),
        run,
        REQUESTS,
        {
          id: () => crypto.randomUUID(),
          progress: (p) => {
            if (!left.current) setProgress(p);
          },
          stopped: () => left.current,
        },
      );
      // It counts now, though nobody is here to see it: its card and Publish have to say so.
      if (left.current) return await reload();
      if (result.active) return await done(result);
      setNot(result.not);
      setProblem('None of them could be stored, so nothing counts yet. Look at them again.');
      await refresh();
    } catch (e) {
      // What it stored before it stopped has a card of its own.
      if (e instanceof Stopped || left.current) return await reload();
      if (run.activating !== null) {
        setUnanswered(true);
        setProblem(`${messageOf(e)} They may be approved already: press “Carry on” to find out.`);
        return;
      }
      setProblem(
        `${messageOf(e)} None of them counts yet. Nothing is stored twice if you carry on.`,
      );
      await refresh();
    } finally {
      if (!left.current) {
        setProgress(null);
        // Without an answer yet, what's around a brand rule in use waits until it's carried on with.
        if (adding === null || run.activating === null) setRunning(false);
      }
    }
  };

  if (judged === null) {
    return (
      <>
        <Problem text={problem} />
        <p className="muted" role="status">
          Checking {productCount(products.length)} against their own lists…
        </p>
      </>
    );
  }
  const titles = new Map(products.map((p) => [p.barcode, p.title]));
  const statements = [...new Set(chosen.map((j) => splitStatement(j.statement).says))];
  const related = [...new Set(chosen.flatMap((j) => j.related))];
  return (
    <>
      <p>
        <strong>It can cover {productCount(ready.length)}</strong>
        {ready.length > 0 && (
          <span className="muted">
            : {ready.filter((j) => j.changes.length > 0).length} get another answer
          </span>
        )}
        .{' '}
        {others.length > 0 && (
          <span className="muted">
            {others.reduce((n, g) => n + g.of.length, 0)} more with these names can’t be, and
            they’re at the end.
          </span>
        )}
      </p>
      {ready.length === 0 ? (
        <p className="empty">No product of the brand that it could cover.</p>
      ) : (
        <fieldset className="panel-fields" disabled={busy || unanswered}>
          <input
            className="input"
            aria-label="Show only"
            placeholder="Show only names, sizes or barcodes with…"
            value={typed}
            maxLength={200}
            onChange={(event) => {
              setTyped(event.target.value);
              setAt(0);
            }}
          />
          <div className="between">
            <div className="row">
              <button
                type="button"
                className="button button-small"
                disabled={items.length === 0}
                onClick={() => tick(items, true)}
              >
                Tick all {items.length} on this page
              </button>
              <button
                type="button"
                className="button button-small"
                disabled={items.length === 0}
                onClick={() => tick(items, false)}
              >
                Untick them
              </button>
            </div>
            <span className="small muted" role="status">
              {chosen.length} of {ready.length} ticked
              {unseen > 0 && `, ${unseen} not looked at yet`}
            </span>
          </div>
          {shown.length === 0 && <p className="empty">None has that.</p>}
          <ul className="stack product-list" ref={list}>
            {items.map((j) => (
              <Product
                key={j.barcode}
                judged={j}
                ticked={isMarked(ticks, j)}
                tick={tick}
                except={adding?.except ?? null}
              />
            ))}
          </ul>
          <Pager
            page={page}
            of={of}
            go={(to) => {
              setAt(to);
              showFromTop(list.current);
            }}
          />
        </fieldset>
      )}
      {others.map((group) => (
        <details key={group.reason} className="fold">
          <summary>
            Can’t be covered, {productCount(group.of.length)}: {group.reason}
          </summary>
          {group.of[0]?.state === 'has_rule' && (
            <p className="small muted">
              {group.of.length === 1 ? 'It keeps that rule' : 'They keep those rules'}, under
              Product rules or on another brand rule’s card. A product has one rule for each
              ingredient and where it is.
            </p>
          )}
          <ul className="stack product-list">
            {group.of.map((j) => (
              <li key={j.barcode} className="wrap">
                <ProductLine title={j.title} facts={j.facts} />
                <FoldedList facts={j.facts} />
              </li>
            ))}
          </ul>
        </details>
      ))}
      <OpenFoodFactsCredit />

      {chosen.length > 0 && unseen > 0 && (
        <p className="banner">
          Look at every page before you approve: {unseen} of them{' '}
          {unseen === 1 ? 'hasn’t' : 'haven’t'} been on screen yet, and those you don’t tick are{' '}
          {adding === null ? 'left out' : 'put away'}.
        </p>
      )}
      {adding !== null &&
        chosen.length === 0 &&
        ready.length > 0 &&
        unseen === 0 &&
        !unanswered && <PutAway ready={ready} putAway={adding.putAway} wait={waits} />}
      {chosen.length > 0 && unseen === 0 && (
        <fieldset className="panel-fields rule-box" disabled={busy || unanswered}>
          <h3>What you’re approving: {productCount(chosen.length)}</h3>
          {statements.map((s) => (
            <p key={s}>{s}</p>
          ))}
          {related.map((text) => (
            <p key={text} className="small muted">
              {text}
            </p>
          ))}
          {leftOut.length > 0 && (
            <details>
              <summary>
                {adding === null
                  ? `Left out: ${productCount(leftOut.length)} you didn’t tick. Each becomes an exception, which you can take out later.`
                  : `Put away: ${productCount(leftOut.length)} you didn’t tick. They come back if their list changes, or when you ask for them on the brand rule’s card.`}
              </summary>
              <ul className="stack product-list">
                {leftOut.map((j) => (
                  <li key={j.barcode} className="wrap">
                    <ProductLine title={j.title} facts={j.facts} />
                  </li>
                ))}
              </ul>
            </details>
          )}
          <label className="option statement">
            <input
              type="checkbox"
              checked={saidFor === key}
              onChange={(event) => setSaidFor(event.target.checked ? key : null)}
            />
            <strong>
              The evidence says this about every one of {chosen.length === 1 ? 'these' : 'the'}{' '}
              {productCount(chosen.length)} ticked, for every place named under each.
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
                It could make verdicts less strict. I opened the evidence, and it really is from who
                it says it’s from.
              </span>
            </label>
          )}
          <label className="field">
            <span>Note for yourself (optional)</span>
            <textarea
              className="input"
              value={note}
              maxLength={2000}
              onChange={(event) => setNote(event.target.value)}
            />
          </label>
        </fieldset>
      )}
      {not.length > 0 && <NotCovered not={not} titles={titles} />}
      <Problem text={problem} />
      {((chosen.length > 0 && unseen === 0) || busy || unanswered) && (
        <div className="row">
          <button
            type="button"
            className="button button-primary"
            disabled={busy || (!canApprove && !unanswered)}
            onClick={() => void approve()}
          >
            {progress !== null
              ? `Storing ${progress.sent} of ${progress.of}…`
              : unanswered
                ? 'Carry on'
                : adding !== null
                  ? `Cover ${productCount(chosen.length)}`
                  : run.brandRuleId !== null
                    ? `Carry on with ${productCount(chosen.length)}`
                    : `Approve ${productCount(chosen.length)}`}
          </button>
          {busy && <span className="small muted">Stay on this page until it’s done.</span>}
          {waits && !busy && !unanswered && (
            <span className="small muted" role="status">
              {checking ? 'Checking them again…' : 'Waits for the lists being checked below.'}
            </span>
          )}
        </div>
      )}
    </>
  );
}

/** The products that were ticked and aren't covered, and why. */
export function NotCovered({
  not,
  titles,
}: {
  not: readonly NotStored[];
  titles: ReadonlyMap<string, string>;
}) {
  return (
    <div className="stack">
      <span className="label">Not covered</span>
      <ul className="stack">
        {not.map((n) => (
          <li key={n.barcode} className="banner wrap">
            {titles.get(n.barcode) ?? n.barcode}: {n.why}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Product({
  judged: j,
  ticked,
  tick,
  except,
}: {
  judged: Judged;
  ticked: boolean;
  tick: (these: readonly Judged[], on: boolean) => void;
  /** For a brand rule in use: makes the product an exception. */
  except: Adding['except'] | null;
}) {
  const [excepting, setExcepting] = useState(false);
  return (
    <li>
      <div className="between">
        <label className="option">
          <input
            type="checkbox"
            checked={ticked}
            onChange={(event) => tick([j], event.target.checked)}
          />
          <span className="wrap">
            <ProductLine title={j.title} facts={j.facts} />
            <br />
            <span className="small">
              {j.changes.length > 0 ? j.changes.join('; ') : 'No answer changes'}
            </span>
            <br />
            <span className="small muted">{splitStatement(j.statement).where}</span>
          </span>
        </label>
        {except !== null && !excepting && (
          <button type="button" className="button button-small" onClick={() => setExcepting(true)}>
            Not this one
          </button>
        )}
      </div>
      <FoldedList facts={j.facts} />
      {except !== null && excepting && (
        <NotThisOne run={(...said) => except(j, ...said)} cancel={() => setExcepting(false)} />
      )}
    </li>
  );
}

const WHY_NOT: { id: ExceptionWhy; label: string }[] = [
  { id: 'evidence', label: 'The evidence leaves it out' },
  { id: 'look_alike', label: 'It isn’t this brand’s' },
  { id: 'left_out', label: 'I’m leaving it out' },
];

/** Why a product is an exception. It isn't covered by anything, so nothing else changes. */
function NotThisOne({
  run,
  cancel,
}: {
  run: (why: ExceptionWhy, note: string, requestId: string) => Promise<void>;
  cancel: () => void;
}) {
  const [requestId] = useState(() => crypto.randomUUID());
  const [why, setWhy] = useState<ExceptionWhy>('evidence');
  const [note, setNote] = useState('');
  const { busy, error, go } = useAction();
  const hint = useId();
  return (
    <form
      className="panel"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && note.trim() !== '') void go(() => run(why, note.trim(), requestId));
      }}
    >
      <div className="tiles">
        <label className="field">
          <span>Why</span>
          <select
            className="input"
            value={why}
            disabled={busy}
            onChange={(event) => setWhy(event.target.value as ExceptionWhy)}
          >
            {WHY_NOT.map(({ id, label }) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Note</span>
          <input
            className="input"
            value={note}
            maxLength={2000}
            disabled={busy}
            aria-describedby={hint}
            onChange={(event) => setNote(event.target.value)}
          />
        </label>
      </div>
      <p id={hint} className="small muted">
        It becomes an exception, so it doesn’t come back, whatever its list. You can take the
        exception out on the brand rule’s card.
      </p>
      <Problem text={error} />
      <div className="row">
        <button
          type="submit"
          className="button button-primary"
          disabled={busy || note.trim() === ''}
        >
          {busy ? 'Working…' : 'Make it an exception'}
        </button>
        <button type="button" className="button" disabled={busy} onClick={cancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** With none ticked: all of them are looked at, and none is this brand rule's for now. */
function PutAway({
  ready,
  putAway,
  wait,
}: {
  ready: readonly Judged[];
  putAway: Adding['putAway'];
  wait: boolean;
}) {
  const { busy, error, go } = useAction();
  return (
    <div className="stack">
      <p className="small muted">
        Tick those the evidence covers. If it covers none of them, put them away: each comes back if
        its list changes.
      </p>
      <Problem text={error} />
      <div className="row">
        <button
          type="button"
          className="button"
          disabled={busy || wait}
          onClick={() => void go(() => putAway(ready))}
        >
          {busy ? 'Working…' : ready.length === 1 ? 'Put it away' : `Put all ${ready.length} away`}
        </button>
      </div>
    </div>
  );
}
