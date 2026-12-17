import { useEffect, useRef, useState } from 'react';
import { recheckMember, retireMember } from '../api/client.ts';
import type { BrandRuleRow } from '../api/types.ts';
import { FoldedList, productCount, ProductLine } from '../components/brand-pieces.tsx';
import type { Attempt, Say } from '../components/notice.tsx';
import { Diff, NoteForm, Pill, Problem, useAction } from '../components/pieces.tsx';
import type { MemberView } from '../model/brand-cards.ts';
import { splitStatement } from '../model/brand-rule.ts';
import { checkAgain, Stopped, type Progress, type ToCheck } from '../model/brand-run.ts';
import { dayMonthYear, listOrigin } from '../model/format.ts';

const ADDED = { approved: '', automatic: 'covered automatically', folded: '' };

/** A changed product that can be checked against its new list, or null. */
function toCheck(m: MemberView): ToCheck | null {
  const { recheck } = m;
  if (recheck === null || recheck.problems.length > 0) return null;
  const { statement, needsOpened, key } = recheck;
  return { ruleId: m.ruleId, title: m.title, statement, needsOpened, key };
}

/**
 * Checks products against their new lists, and says what came of it at the top of the page. Kept
 * beside the list, so one whose answer was lost is done once when it's tried again.
 */
export function useChecks({
  say,
  reload,
  again,
}: {
  say: Say;
  reload: () => Promise<void>;
  /** Reads the brand rule's news again, when it isn't how the page showed it. */
  again: () => void;
}) {
  const [progress, setProgress] = useState<Progress | null>(null);
  const ids = useRef(new Map<string, string>());
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);
  const check = async (these: readonly MemberView[]) => {
    const items = these.map(toCheck).filter((c) => c !== null);
    setProgress({ sent: 0, of: items.length });
    try {
      const { checked, not, stopped } = await checkAgain(items, ids.current, recheckMember, {
        id: () => crypto.randomUUID(),
        progress: setProgress,
        stopped: () => left.current,
      });
      const only = items.length === 1 ? items[0]!.title : productCount(checked);
      const well = not.length === 0 && stopped === null;
      say(
        [
          ...(checked > 0
            ? [
                `${only} ${checked === 1 ? 'is' : 'are'} checked against ${checked === 1 ? 'its new list' : 'their new lists'}. Phones get ${checked === 1 ? 'it' : 'them'} once you publish.`,
              ]
            : []),
          ...not.map((n) => `${n.title}: ${n.why}`),
          ...(stopped === null
            ? []
            : [
                `It stopped at ${stopped.title}: ${stopped.why} It may be checked all the same: it’s still listed if it isn’t.`,
              ]),
        ].join(' '),
        { done: well },
      );
      await reload();
      if (!well) again();
    } catch (e) {
      // What was checked before the page was left shows when it's opened again.
      if (!(e instanceof Stopped)) throw e;
      await reload();
    } finally {
      if (!left.current) setProgress(null);
    }
  };
  return { check, progress };
}

export type Checks = ReturnType<typeof useChecks>;

/** One of a brand rule's products, and what can be done about it. */
export function Member({
  brand,
  member: m,
  checks,
  keep = null,
  attempt,
  say,
  reload,
}: {
  brand: BrandRuleRow;
  member: MemberView;
  checks: Checks;
  /** Keeps one the brand rule wouldn't take in now, where the page knows what the owner sees. */
  keep?: (() => Promise<void>) | null;
  attempt: Attempt;
  say: Say;
  reload: () => Promise<void>;
}) {
  const [retiring, setRetiring] = useState(false);
  const keeping = useAction();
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
          {m.notTakenIn !== null && !m.changed && keep !== null && !retiring && (
            <button
              type="button"
              className="button button-small"
              disabled={keeping.busy}
              onClick={() => void keeping.go(() => attempt(keep))}
            >
              {keeping.busy ? 'Working…' : 'Keep it'}
            </button>
          )}
          {!retiring && (
            <button
              type="button"
              className="button button-small button-danger"
              disabled={checks.progress !== null || keeping.busy}
              onClick={() => setRetiring(true)}
            >
              Retire it
            </button>
          )}
        </span>
      </div>
      <Problem text={keeping.error} />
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
      {!retiring && <StillHolds brand={brand} member={m} checks={checks} />}
      {retiring && (
        <NoteForm
          label="Why it’s retired"
          hint="It becomes an exception, so it doesn’t come back. It stops counting on phones once you publish."
          action="Retire this product"
          danger
          run={(note) =>
            attempt(async () => {
              await retireMember(m.ruleId, note);
              say(`${m.title} is retired. Phones hear of it once you publish.`);
              await reload();
            })
          }
          cancel={() => setRetiring(false)}
        />
      )}
    </li>
  );
}

/**
 * A product whose list changed, against its new one, with the brand rule's own evidence: one click,
 * which says what it confirms (decided 2026-12-14).
 */
function StillHolds({
  brand,
  member,
  checks,
}: {
  brand: BrandRuleRow;
  member: MemberView;
  checks: Checks;
}) {
  if (toCheck(member) === null) return null;
  const { statement, changes, related, needsOpened } = member.recheck!;
  const { says, where } = splitStatement(statement);
  return (
    <div className="panel">
      <p>
        {changes.length > 0 ? changes.join('; ') : 'No answer changes'}. The evidence, from{' '}
        {dayMonthYear(brand.evidence.date)}, would say of the new list: {says} {where}
      </p>
      {related.map((text) => (
        <p key={text} className="small muted">
          {text}
        </p>
      ))}
      <div className="row">
        <button
          type="button"
          className="button button-primary"
          disabled={checks.progress !== null}
          onClick={() => void checks.check([member])}
        >
          It still holds
        </button>
        <span className="small muted">{confirms(needsOpened, 1)}</span>
      </div>
    </div>
  );
}

const confirms = (needsOpened: boolean, products: number) =>
  `Pressing it says that the evidence covers the new ${products === 1 ? 'list' : 'lists'} too, for every place named${
    needsOpened ? ', and that you opened it and it really is from who it says it’s from' : ''
  }.`;

/** The same for every changed product that's on screen, once each has been looked at. */
export function AllStillHold({
  members,
  checks,
}: {
  members: readonly MemberView[];
  checks: Checks;
}) {
  const these = members.filter((m) => toCheck(m) !== null);
  const { progress } = checks;
  if (these.length < 2) return null;
  return (
    <div className="panel">
      <p>
        Or all {these.length} changed lists above at once.{' '}
        {confirms(
          these.some((m) => m.recheck!.needsOpened),
          these.length,
        )}
      </p>
      <div className="row">
        <button
          type="button"
          className="button"
          disabled={progress !== null}
          onClick={() => void checks.check(these)}
        >
          {progress !== null && progress.of > 1
            ? `Checking ${progress.sent + 1} of ${progress.of}…`
            : `It still holds for all ${these.length}`}
        </button>
        {progress !== null && progress.of > 1 && (
          <span className="small muted">Stay on this page until it’s done.</span>
        )}
      </div>
    </div>
  );
}
