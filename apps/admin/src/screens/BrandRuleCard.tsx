import { useEffect, useMemo, useRef, useState } from 'react';
import {
  addException,
  brandRuleMembers,
  dropBrandRuleDrafts,
  recheckMember,
  removeException,
  retireBrandRule,
  retireMember,
} from '../api/client.ts';
import type { BrandRuleExceptionRow, BrandRuleMember, BrandRuleRow } from '../api/types.ts';
import type { AdminData } from '../App.tsx';
import {
  exceptionName,
  FoldedList,
  OpenFoodFactsCredit,
  Pager,
  productCount,
  ProductLine,
  showFromTop,
  spotName,
  StatedFacts,
  turns,
} from '../components/brand-pieces.tsx';
import { Diff, NoteForm, Pill, Problem, useAction } from '../components/pieces.tsx';
import {
  countsOf,
  coveredLine,
  memberViews,
  namedBy,
  readMemberRow,
  withoutItsRule,
  type MemberView,
  type ReadMemberRow,
} from '../model/brand-cards.ts';
import {
  pageOf,
  sentException,
  splitStatement,
  storedRule,
  withWords,
  type Judged,
  type TypedException,
} from '../model/brand-rule.ts';
import { dayMonthYear, listOrigin, todayUtc } from '../model/format.ts';
import { everyPage, inTurns, NotWanted } from '../model/in-turns.ts';
import { productTitle } from '../model/queue.ts';
import { ExceptionFields } from './WriteBrandRule.tsx';

const WHY = {
  evidence: 'The evidence leaves it out',
  look_alike: 'It isn’t this brand’s',
  left_out: 'You left it out',
};

type Doing = 'retire' | 'except' | 'drop' | null;

/**
 * Runs a change to a brand rule or one of its products. When it's refused, what's on screen isn't
 * how things are: they're loaded again, so the same thing isn't refused each time.
 */
export type Attempt = (work: () => Promise<void>) => Promise<void>;

/** A brand rule in use: what it says, what it covers, and what can be done about it. */
export function BrandRuleCard({
  brand,
  data,
  waiting,
  unpublished,
  selected,
  attempt,
  stored,
  reload,
}: {
  brand: BrandRuleRow;
  data: AdminData;
  /** Products it could cover that it doesn't, or null until they're counted. */
  waiting: Judged[] | 'failed' | null;
  /** How many of its products phones don't have as they are here. */
  unpublished: number;
  /** The address is about this one, so its products are open. */
  selected: boolean;
  attempt: Attempt;
  /** `gone`: its card leaves this list, so what came of it is brought into view. */
  stored: (notice: string, gone?: boolean) => void;
  reload: () => Promise<void>;
}) {
  const kb = data.release.knowledgeBase;
  const [doing, setDoing] = useState<Doing>(null);
  const [open, setOpen] = useState(selected);
  const card = useRef<HTMLElement>(null);
  useEffect(() => {
    if (selected) showFromTop(card.current);
  }, [selected]);
  const { members, error, load } = useMembers(brand, data, open || doing === 'except');
  const counts = countsOf(brand.id, data.rules);
  const active = brand.status === 'active';
  const kept = brand.exceptions.filter((x) => x.why !== 'left_out');
  const leftOut = brand.exceptions.filter((x) => x.why === 'left_out');
  return (
    <section className="card" ref={card}>
      <div className="between">
        <h2 className="wrap">
          {brand.name}: {spotName(brand.ingredient_id, brand.within_ingredient_id, kb)}
        </h2>
        <span className="row">
          {counts.changed > 0 && (
            <Pill tone="new">
              {counts.changed === 1 ? '1 list' : `${counts.changed} lists`} changed
            </Pill>
          )}
          {unpublished > 0 && <Pill tone="new">{unpublished} not published</Pill>}
          <Pill tone={active ? 'safer' : 'neutral'}>{active ? 'Active' : 'Retired'}</Pill>
        </span>
      </div>
      <StatedFacts
        stated={storedRule(brand)}
        kb={kb}
        more={
          active
            ? [
                { label: 'Covers', value: coveredLine(counts) },
                { label: 'Waiting', value: <Waiting judged={waiting} /> },
                {
                  label: 'Changed',
                  value:
                    counts.changed === 0
                      ? 'None'
                      : `${productCount(counts.changed)} with another list now. ${
                          counts.changed === 1
                            ? 'It doesn’t count until it’s'
                            : 'They don’t count until they’re'
                        } checked again.`,
                },
              ]
            : [
                {
                  label: 'Covered',
                  value: `${productCount(counts.retired)}, each retired with it or before`,
                },
              ]
        }
      />

      {counts.drafts > 0 && (
        <p className="banner">
          {productCount(counts.drafts)} of it stored by a run that stopped, and not approved. They
          don’t count.
        </p>
      )}

      <Exceptions
        label="Exceptions"
        rows={kept}
        active={active}
        attempt={attempt}
        reload={reload}
      />
      <Exceptions
        label="Left out by you"
        rows={leftOut}
        active={active}
        attempt={attempt}
        reload={reload}
      />

      {active && doing === null && (
        <div className="row">
          <button
            type="button"
            className="button button-small"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {open ? 'Hide its products' : 'Show its products'}
          </button>
          <button type="button" className="button button-small" onClick={() => setDoing('except')}>
            Add an exception
          </button>
          {counts.drafts > 0 && (
            <button type="button" className="button button-small" onClick={() => setDoing('drop')}>
              Drop what wasn’t approved
            </button>
          )}
          <button
            type="button"
            className="button button-small button-danger"
            onClick={() => setDoing('retire')}
          >
            Retire the brand rule
          </button>
        </div>
      )}
      {doing === 'drop' && (
        <Sure
          text={`Drop the ${productCount(counts.drafts)} that weren’t approved? They count for nothing now.`}
          action="Drop them"
          run={() =>
            attempt(async () => {
              await dropBrandRuleDrafts(brand.id, null);
              await reload();
              setDoing(null);
            })
          }
          cancel={() => setDoing(null)}
        />
      )}
      {doing === 'retire' && (
        <NoteForm
          label="Why it’s retired"
          hint={`All ${productCount(counts.members)} stop counting together on phones once you publish, and go back to what their labels and the database say.`}
          action={`Retire it and its ${productCount(counts.members)}`}
          danger
          run={(note) =>
            attempt(async () => {
              const { retired } = await retireBrandRule(brand.id, note);
              stored(
                `${brand.name}’s brand rule is retired, with ${productCount(retired)}. Phones hear of it once you publish.`,
                true,
              );
              await reload();
            })
          }
          cancel={() => setDoing(null)}
        />
      )}
      {(open || doing === 'except') && error !== null && (
        <>
          <Problem
            text={
              members === null
                ? error
                : `Its products couldn’t be loaded again, so they’re shown as they were. ${error}`
            }
          />
          <div className="row">
            <button type="button" className="button button-small" onClick={load}>
              Try again
            </button>
          </div>
        </>
      )}
      {(open || doing === 'except') && error === null && members === null && (
        <p className="muted" role="status">
          Loading its products…
        </p>
      )}
      {doing === 'except' && members !== null && (
        <AddException
          brand={brand}
          data={data}
          members={members}
          attempt={attempt}
          done={async (text) => {
            stored(text);
            await reload();
            setDoing(null);
          }}
          cancel={() => setDoing(null)}
        />
      )}
      {open && members !== null && (
        <Members
          brand={brand}
          members={members}
          attempt={attempt}
          stored={stored}
          reload={reload}
        />
      )}
    </section>
  );
}

function Waiting({ judged }: { judged: Judged[] | 'failed' | null }) {
  if (judged === null) return <span className="muted">Counting…</span>;
  if (judged === 'failed') return <span className="muted">Couldn’t be counted just now</span>;
  if (judged.length === 0) return 'None';
  return (
    <details>
      <summary>
        {productCount(judged.length)} it could cover and doesn’t, so{' '}
        {judged.length === 1 ? 'its' : 'their'} answers stay as they are. Adding them comes with the
        review queue’s cards.
      </summary>
      <ul className="small">
        {judged.map((j) => (
          <li key={j.barcode} className="wrap">
            <ProductLine title={j.title} facts={j.facts} />
          </li>
        ))}
      </ul>
    </details>
  );
}

/** Its products as they are now, loaded when they're asked for, and again after each change. */
function useMembers(brand: BrandRuleRow, data: AdminData, wanted: boolean) {
  const [loaded, setLoaded] = useState<{ data: AdminData; rows: ReadMemberRow[] } | null>(null);
  const { busy, error, go } = useAction();
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
  const load = () =>
    void go(async () => {
      try {
        const rows = await everyPage<BrandRuleMember>(async (after) => {
          const { members, next } = await brandRuleMembers(brand.id, after);
          return { rows: members, next };
        });
        const read = await inTurns(
          rows,
          (r) => readMemberRow(r, data.release.knowledgeBase),
          turns(() => gone.current),
        );
        setLoaded({ data, rows: read });
      } catch (e) {
        if (!(e instanceof NotWanted)) throw e;
      }
    });
  const stale = wanted && loaded?.data !== data;
  useEffect(() => {
    // Once each time the page's data changes; after an error, when the owner asks.
    if (stale && !busy && error === null) load();
  });
  const { rules, release } = data;
  const today = todayUtc(new Date());
  const members = useMemo(
    () => (loaded === null ? null : memberViews(loaded.rows, brand, rules, release, today)),
    [loaded, brand, rules, release, today],
  );
  return { members, error, load };
}

function Exceptions({
  label,
  rows,
  active,
  attempt,
  reload,
}: {
  label: string;
  rows: readonly BrandRuleExceptionRow[];
  active: boolean;
  attempt: Attempt;
  reload: () => Promise<void>;
}) {
  if (rows.length === 0) return null;
  return (
    <details>
      <summary>
        {label}: {rows.length}
      </summary>
      <ul className="stack product-list">
        {rows.map((x) => (
          <Exception key={x.id} row={x} active={active} attempt={attempt} reload={reload} />
        ))}
      </ul>
    </details>
  );
}

function Exception({
  row,
  active,
  attempt,
  reload,
}: {
  row: BrandRuleExceptionRow;
  active: boolean;
  attempt: Attempt;
  reload: () => Promise<void>;
}) {
  const [taking, setTaking] = useState(false);
  const name =
    row.barcode === null
      ? exceptionName({ words: row.words ?? '' })
      : row.product
        ? productTitle(row.product, row.barcode)
        : exceptionName({ barcode: row.barcode });
  return (
    <li className="stack">
      <div className="between">
        <span className="wrap">
          {name}
          <br />
          <span className="small muted">
            {WHY[row.why]}, {dayMonthYear(row.added_at)}: {row.note}
          </span>
        </span>
        {active && !taking && (
          <button type="button" className="button button-small" onClick={() => setTaking(true)}>
            Take it out
          </button>
        )}
      </div>
      {taking && (
        <NoteForm
          label="Why it isn’t an exception"
          hint="No product is covered by this. Those it kept out wait for you to look at them."
          action="Take the exception out"
          run={(note) =>
            attempt(async () => {
              await removeException(row.id, note);
              await reload();
            })
          }
          cancel={() => setTaking(false)}
        />
      )}
    </li>
  );
}

/** An exception for a brand rule in use, with what it does to the products it names. */
function AddException({
  brand,
  data,
  members,
  attempt,
  done,
  cancel,
}: {
  brand: BrandRuleRow;
  data: AdminData;
  members: readonly MemberView[];
  attempt: Attempt;
  done: (notice: string) => Promise<void>;
  cancel: () => void;
}) {
  const [typed, setTyped] = useState<TypedException>({
    by: 'words',
    text: '',
    why: 'evidence',
    note: '',
  });
  const [requestId] = useState(() => crypto.randomUUID());
  const { busy, error, go } = useAction();
  const sent = sentException(typed);
  const named = useMemo(() => {
    const exception = sentException({ ...typed, note: typed.note.trim() || 'x' });
    return typeof exception === 'string'
      ? []
      : namedBy(exception, members).map((m) => ({
          member: m,
          back: withoutItsRule(m, data.rules, data.release),
        }));
  }, [typed, members, data.rules, data.release]);
  return (
    <form
      className="panel"
      onSubmit={(event) => {
        event.preventDefault();
        if (typeof sent === 'string' || busy) return;
        void go(() =>
          attempt(async () => {
            const { retired } = await addException({
              brand_rule_id: brand.id,
              request_id: requestId,
              exception: sent,
              retire: named.map((n) => n.member.ruleId).sort(),
              note: null,
            });
            await done(
              retired.length === 0
                ? 'The exception is stored.'
                : `The exception is stored, and ${productCount(retired.length)} retired. Phones hear of it once you publish.`,
            );
          }),
        );
      }}
    >
      <h3>Add an exception</h3>
      <fieldset className="panel-fields" disabled={busy}>
        <ExceptionFields typed={typed} change={setTyped} />
        {typed.text.trim() !== '' &&
          (named.length === 0 ? (
            <p className="muted">It names none of the products that are covered now.</p>
          ) : (
            <div className="rule-box">
              <span className="label">It stops covering {productCount(named.length)}</span>
              <ul className="stack product-list">
                {named.map(({ member, back }) => (
                  <li key={member.ruleId} className="wrap">
                    <ProductLine title={member.title} facts={member.facts} />
                    <br />
                    <span className="small">
                      {back.length > 0 ? back.join('; ') : 'No answer changes'}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
      </fieldset>
      {typeof sent === 'string' && typed.text.trim() !== '' && <p className="banner">{sent}</p>}
      <Problem text={error} />
      <div className="row">
        <button
          type="submit"
          className="button button-primary"
          disabled={busy || typeof sent === 'string'}
        >
          {busy
            ? 'Working…'
            : named.length === 0
              ? 'Add the exception'
              : `Add it and retire ${productCount(named.length)}`}
        </button>
        <button type="button" className="button" disabled={busy} onClick={cancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function Members({
  brand,
  members,
  attempt,
  stored,
  reload,
}: {
  brand: BrandRuleRow;
  members: readonly MemberView[];
  attempt: Attempt;
  stored: (notice: string) => void;
  reload: () => Promise<void>;
}) {
  const [typed, setTyped] = useState('');
  const [at, setAt] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  const { items, page, of } = pageOf(withWords(members, typed), at);
  return (
    <div className="panel">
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
      {items.length === 0 && (
        <p className="empty">{members.length === 0 ? 'It covers none now.' : 'None has that.'}</p>
      )}
      <ul className="stack product-list" ref={list}>
        {items.map((m) => (
          <Member
            key={`${m.ruleId}/${m.facts.ingredients?.fingerprint}`}
            brand={brand}
            member={m}
            attempt={attempt}
            stored={stored}
            reload={reload}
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
      <OpenFoodFactsCredit />
    </div>
  );
}

const ADDED = { approved: '', automatic: 'covered automatically', folded: '' };

function Member({
  brand,
  member: m,
  attempt,
  stored,
  reload,
}: {
  brand: BrandRuleRow;
  member: MemberView;
  attempt: Attempt;
  stored: (notice: string) => void;
  reload: () => Promise<void>;
}) {
  const [retiring, setRetiring] = useState(false);
  const [checking, setChecking] = useState(false);
  const now = m.facts.ingredients;
  return (
    <li className="stack">
      <div className="between">
        <span className="wrap">
          <ProductLine
            title={m.title}
            facts={m.facts}
            more={[`Checked ${dayMonthYear(m.checkedAt)}`, ADDED[m.addedBy]]}
          />
        </span>
        <span className="row">
          {m.changed && <Pill tone="new">List changed</Pill>}
          {!retiring && !checking && (
            <>
              {m.recheck !== null && m.recheck.problems.length === 0 && (
                <button
                  type="button"
                  className="button button-small button-primary"
                  onClick={() => setChecking(true)}
                >
                  Check it again
                </button>
              )}
              <button
                type="button"
                className="button button-small button-danger"
                onClick={() => setRetiring(true)}
              >
                Retire it
              </button>
            </>
          )}
        </span>
      </div>
      {m.notTakenIn !== null && (
        <p className="banner">
          The brand rule wouldn’t take it in now. {m.notTakenIn}{' '}
          {m.changed
            ? 'Its list has changed too, so it doesn’t count any more, and it can’t be checked again. Retire it.'
            : 'It still counts on phones while its list is the same, until you retire it.'}
        </p>
      )}
      {m.changed && (
        <div className="tiles">
          <div className="tile">
            <span className="label">Checked against, {dayMonthYear(m.checkedAt)}</span>
            {m.checkedText === null ? (
              <p className="muted">We didn’t keep that list.</p>
            ) : (
              <p className="list-text">
                <Diff before={m.checkedText} after={now?.text ?? ''} side="before" />
              </p>
            )}
          </div>
          <div className="tile">
            <span className="label">
              {now ? listOrigin(now.source, now.source_date) : 'No list now'}
            </span>
            {now && (
              <p className="list-text">
                <Diff before={m.checkedText ?? now.text} after={now.text} side="after" />
              </p>
            )}
          </div>
        </div>
      )}
      {m.recheck !== null && m.recheck.problems.length > 0 && (
        <p className="banner">
          It can’t be checked again, and doesn’t count any more: {m.recheck.problems.join(' ')}
        </p>
      )}
      {!m.changed && <FoldedList facts={m.facts} />}
      {checking && m.recheck !== null && (
        <CheckAgain
          brand={brand}
          member={m}
          attempt={attempt}
          done={async () => {
            stored(`${m.title} is checked against its new list. Phones get it once you publish.`);
            await reload();
            setChecking(false);
          }}
          cancel={() => setChecking(false)}
        />
      )}
      {retiring && (
        <NoteForm
          label="Why it’s retired"
          hint="It becomes an exception, so it doesn’t come back. It stops counting on phones once you publish."
          action="Retire this product"
          danger
          run={(note) =>
            attempt(async () => {
              await retireMember(m.ruleId, note);
              stored(`${m.title} is retired. Phones hear of it once you publish.`);
              await reload();
            })
          }
          cancel={() => setRetiring(false)}
        />
      )}
    </li>
  );
}

/** A product whose list changed, against its new one, with the brand rule's own evidence. */
function CheckAgain({
  brand,
  member,
  attempt,
  done,
  cancel,
}: {
  brand: BrandRuleRow;
  member: MemberView;
  attempt: Attempt;
  done: () => Promise<void>;
  cancel: () => void;
}) {
  const { statement, changes, related, needsOpened, key } = member.recheck!;
  const [requestId] = useState(() => crypto.randomUUID());
  const [saidFor, setSaidFor] = useState<string | null>(null);
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  const { busy, error, go } = useAction();
  const { says, where } = splitStatement(statement);
  const ready = saidFor === key && (!needsOpened || openedFor === key);
  return (
    <form
      className="panel"
      onSubmit={(event) => {
        event.preventDefault();
        if (!ready || busy) return;
        void go(() =>
          attempt(async () => {
            await recheckMember({
              rule_id: member.ruleId,
              request_id: requestId,
              confirmed: [statement],
              opened: needsOpened && openedFor === key,
              key,
              note: null,
            });
            await done();
          }),
        );
      }}
    >
      <fieldset className="panel-fields" disabled={busy}>
        <p>
          The evidence is from {dayMonthYear(brand.evidence.date)}
          {member.facts.ingredients &&
            `, and this list from ${dayMonthYear(member.facts.ingredients.source_date)}`}
          . {changes.length > 0 ? changes.join('; ') : 'No answer changes'}.
        </p>
        {related.map((text) => (
          <p key={text} className="small muted">
            {text}
          </p>
        ))}
        <label className="option statement">
          <input
            type="checkbox"
            checked={saidFor === key}
            onChange={(event) => setSaidFor(event.target.checked ? key : null)}
          />
          <span>
            <strong>The evidence says this about the new list too, for every place named:</strong>
            <br />
            {says} {where}
          </span>
        </label>
        {needsOpened && (
          <label className="option">
            <input
              type="checkbox"
              checked={openedFor === key}
              onChange={(event) => setOpenedFor(event.target.checked ? key : null)}
            />
            <span>
              It could make a verdict less strict. I opened the evidence, and it really is from who
              it says it’s from.
            </span>
          </label>
        )}
      </fieldset>
      <Problem text={error} />
      <div className="row">
        <button type="submit" className="button button-primary" disabled={!ready || busy}>
          {busy ? 'Working…' : 'Store it as checked'}
        </button>
        <button type="button" className="button" disabled={busy} onClick={cancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** Something that can't be taken back, asked once. */
function Sure({
  text,
  action,
  run,
  cancel,
}: {
  text: string;
  action: string;
  run: () => Promise<void>;
  cancel: () => void;
}) {
  const { busy, error, go } = useAction();
  return (
    <div className="panel">
      <p>{text}</p>
      <Problem text={error} />
      <div className="row">
        <button
          type="button"
          className="button button-danger"
          disabled={busy}
          onClick={() => void go(run)}
        >
          {busy ? 'Working…' : action}
        </button>
        <button type="button" className="button" disabled={busy} onClick={cancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** A brand rule whose approval stopped before any of its products counted. */
export function UnfinishedCard({
  brand,
  data,
  carryOn,
  attempt,
  stored,
  reload,
}: {
  brand: BrandRuleRow;
  data: AdminData;
  carryOn: () => void;
  attempt: Attempt;
  stored: (notice: string, gone?: boolean) => void;
  reload: () => Promise<void>;
}) {
  const kb = data.release.knowledgeBase;
  const { drafts } = countsOf(brand.id, data.rules);
  const [dropping, setDropping] = useState(false);
  return (
    <section className="card">
      <div className="between">
        <h2 className="wrap">
          {brand.name}: {spotName(brand.ingredient_id, brand.within_ingredient_id, kb)}
        </h2>
        <Pill tone="new">Not approved yet</Pill>
      </div>
      <p>
        Its approval stopped on {dayMonthYear(brand.created_at)},{' '}
        {drafts === 0 ? 'before any product was stored' : `with ${productCount(drafts)} stored`}.
        Nothing of it counts, here or on phones, until you carry on.
      </p>
      {!dropping && (
        <div className="row">
          <button type="button" className="button button-primary" onClick={carryOn}>
            Carry on
          </button>
          <button type="button" className="button button-danger" onClick={() => setDropping(true)}>
            Drop it
          </button>
        </div>
      )}
      {dropping && (
        <NoteForm
          label="Why it’s dropped"
          hint={
            drafts === 0
              ? 'It never counted.'
              : `The brand rule and the ${productCount(drafts)} stored for it go. None of them ever counted.`
          }
          action="Drop it"
          danger
          run={(note) =>
            attempt(async () => {
              await retireBrandRule(brand.id, note);
              stored(`${brand.name}’s unfinished brand rule is dropped.`, true);
              await reload();
            })
          }
          cancel={() => setDropping(false)}
        />
      )}
    </section>
  );
}
