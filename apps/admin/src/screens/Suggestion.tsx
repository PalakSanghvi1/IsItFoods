import { useCallback, useEffect, useMemo, useState } from 'react';
import { scopeLabel, type Review } from '@isitfoods/engine';
import { approve, checkAgain, decide, loadSuggestion, reopen } from '../api/client.ts';
import type { Status, Suggestion } from '../api/types.ts';
import type { AdminData } from '../App.tsx';
import {
  CheckLine,
  CurrentList,
  Facts,
  messageOf,
  NoteForm,
  Photo,
  Pill,
  Problem,
  ShopperLink,
  useAction,
} from '../components/pieces.tsx';
import { RuleEditor } from '../components/RuleEditor.tsx';
import { dayMonthYear, listOrigin, longAge, modelName, todayUtc } from '../model/format.ts';
import {
  directionPill,
  isOpen,
  productTitle,
  STATUS_LABELS,
  suggestionTitle,
} from '../model/queue.ts';
import {
  categoryLabel,
  checkNow,
  claimAnswer,
  readProduct,
  startingRules,
  type CheckNow,
  type ReadProduct,
} from '../model/review.ts';

const ACTIONS: Record<string, string> = {
  approve: 'Approved',
  reject: 'Rejected',
  ask_for_info: 'Asked for more info',
  close: 'Closed without a rule',
  reopen: 'Reopened',
  check_again: 'Checked again',
  retire_rule: 'Rule retired',
  recheck_rule: 'Rule checked against a new list',
};

/** What came of an action, to show once everything is loaded again. */
interface Notice {
  text: string;
  /** False for something to look at, like a list that changed meanwhile. */
  ok: boolean;
}
type Refresh = (notice: Notice) => Promise<void>;

export function SuggestionDetail({
  id,
  data,
  reload,
}: {
  id: string;
  data: AdminData;
  reload: () => Promise<void>;
}) {
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const load = useCallback(async () => {
    try {
      const found = await loadSuggestion(id);
      setSuggestion(found);
      setError(found ? null : 'That suggestion isn’t there any more.');
    } catch (e) {
      setError(messageOf(e));
    }
  }, [id]);
  useEffect(() => {
    // Reading the suggestion when it's opened.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  if (!suggestion) {
    return (
      <section className="card split-detail">
        {error === null ? <p className="muted">Loading…</p> : <Problem text={error} />}
        {error !== null && (
          <div>
            <button type="button" className="button" onClick={() => void load()}>
              Try again
            </button>
          </div>
        )}
      </section>
    );
  }
  return (
    <Loaded
      suggestion={suggestion}
      data={data}
      error={error}
      notice={notice}
      refresh={async (next) => {
        setNotice(next);
        // Stays open once it's decided and gone from the list, so it can be undone.
        window.location.hash = `queue/${id}`;
        await Promise.all([load(), reload()]);
      }}
    />
  );
}

type Open = 'approve' | 'reject' | 'info' | 'done' | null;

function Loaded({
  suggestion,
  data,
  error,
  notice,
  refresh,
}: {
  suggestion: Suggestion;
  data: AdminData;
  error: string | null;
  notice: Notice | null;
  refresh: Refresh;
}) {
  const { release } = data;
  const kb = release.knowledgeBase;
  const today = todayUtc(new Date());
  const product = useMemo(
    () => readProduct(suggestion.lookup, data.rules, kb),
    [suggestion, data.rules, kb],
  );
  const undecided = isOpen(suggestion.status);
  // Once it's decided, the check as it was then.
  const check = useMemo(
    (): CheckNow =>
      undecided || !suggestion.ai_check
        ? checkNow(suggestion, product, release, today)
        : { kind: 'stored', review: suggestion.ai_check.review },
    [undecided, suggestion, product, release, today],
  );
  const [open, setOpen] = useState<Open>(null);
  const [photoShown, setPhotoShown] = useState<string | null>(null);
  const review = check.kind === 'none' ? null : check.review;
  // Only today's check can be what a rule starts from.
  const draft = check.kind === 'fresh' ? check.review : null;
  const { label, tone } = directionPill(suggestion.direction);
  const answer = claimAnswer(suggestion, kb);
  const { shopper, evidence, lookup } = suggestion;

  const done = async (message: string) => {
    setOpen(null);
    await refresh({ text: message, ok: true });
  };

  return (
    <section className="card split-detail">
      <div className="between">
        <div className="stack">
          <h2>{suggestionTitle(suggestion, kb)}</h2>
          <span className="muted">{productTitle(lookup?.product ?? null, suggestion.barcode)}</span>
        </div>
        <Pill tone={tone}>{label}</Pill>
      </div>
      <p className="small muted">
        From shopper #{shopper.id} · {longAge(suggestion.created_at, new Date())} ·{' '}
        {shopper.earlier === 0
          ? 'first suggestion'
          : `${shopper.accepted} of ${shopper.earlier} earlier suggestions accepted`}
      </p>

      <div className="tiles">
        <div className="tile">
          <span className="label">Claim</span>
          <span>{answer?.text ?? suggestion.claim}</span>
          {answer?.detail && <span className="small muted">{answer.detail}</span>}
          {answer && suggestion.comes_from?.[0] && (
            <span className="small muted">
              In the database: {categoryLabel(suggestion.comes_from[0], kb)}
            </span>
          )}
        </div>
        <div className="tile">
          <span className="label">Products it should cover</span>
          <span>
            {scopeLabel(suggestion.requested_scope ?? 'product', lookup?.product?.brand ?? null)}
          </span>
        </div>
      </div>

      <div className="split">
        {evidence?.file_path && (
          <Photo
            bucket="evidence-photos"
            path={evidence.file_path}
            alt="The photo the shopper sent"
            onShown={() => setPhotoShown(evidence.file_path)}
          />
        )}
        <div className="stack" style={{ flex: '1 1 240px' }}>
          {evidence?.link && (
            <div className="stack">
              <span className="label">Link from the shopper</span>
              <ShopperLink link={evidence.link} />
            </div>
          )}
          {evidence?.note && (
            <div className="stack">
              <span className="label">Note from the shopper</span>
              <p className="wrap">“{evidence.note}”</p>
            </div>
          )}
          {!evidence && <p className="muted">No evidence was sent.</p>}
          {suggestion.ai_check?.reading && (
            <div className="stack">
              <span className="label">AI summary of the evidence</span>
              <p className="wrap">{suggestion.ai_check.reading.summary}</p>
            </div>
          )}
        </div>
      </div>

      {undecided && <ListSent suggestion={suggestion} />}
      <PreCheckPart
        suggestion={suggestion}
        check={check}
        undecided={undecided}
        refresh={async (next) => {
          // A form that's open started from the old check.
          setOpen(null);
          await refresh(next);
        }}
      />
      {review && <Suggested review={review} />}

      {lookup && (
        <details>
          <summary className="label">The product’s ingredient list now</summary>
          <div className="stack" style={{ paddingTop: 8 }}>
            <CurrentList lookup={lookup} />
          </div>
        </details>
      )}

      <Problem text={error} />
      {notice !== null && open === null && (
        <p role="status" className={notice.ok ? 'banner banner-ok' : 'banner'}>
          {notice.text}
        </p>
      )}

      {undecided && open === null && <Choices review={draft} product={product} choose={setOpen} />}
      {undecided && open === 'approve' && product && (
        <RuleEditor
          release={release}
          product={product}
          shopperEvidence={evidence}
          photoShown={photoShown !== null && photoShown === evidence?.file_path}
          listChanged={suggestion.label_fingerprint !== product.list.fingerprint}
          existing={null}
          start={{
            rules: startingRules(suggestion, draft, product),
            kind: draft?.rules[0]?.rule.evidenceKind ?? null,
            date: draft?.rules[0]?.rule.evidenceDate ?? '',
          }}
          action="Approve"
          today={today}
          submit={async (rules, sent) => {
            await approve(suggestion.id, rules, sent);
            await done(
              'Approved. The rule is stored. Phones get it once you publish, in Brand & product rules.',
            );
          }}
          cancel={(changed) => {
            setOpen(null);
            if (changed !== null) void refresh({ text: changed, ok: false });
          }}
        />
      )}
      {undecided && open === 'reject' && (
        <NoteForm
          label="Why it’s rejected"
          hint={SHOPPER_NOTE}
          action="Reject"
          danger
          run={async (note) => {
            await decide(suggestion.id, 'rejected', note);
            await done('Rejected.');
          }}
          cancel={() => setOpen(null)}
        />
      )}
      {undecided && open === 'info' && (
        <NoteForm
          label="What you need to know"
          hint={SHOPPER_NOTE}
          action="Ask for more info"
          run={async (note) => {
            await decide(suggestion.id, 'needs_info', note);
            await done('Stored as waiting for more information.');
          }}
          cancel={() => setOpen(null)}
        />
      )}
      {undecided && open === 'done' && (
        <NoteForm
          label="What was done"
          hint={`For when there’s nothing to make a rule of: the list or the ingredient database was updated instead. ${SHOPPER_NOTE}`}
          action="Close without a rule"
          run={async (note) => {
            await decide(suggestion.id, 'done', note);
            await done('Closed without a rule.');
          }}
          cancel={() => setOpen(null)}
        />
      )}

      {suggestion.status !== 'pending' && <Decided suggestion={suggestion} refresh={refresh} />}
      <History suggestion={suggestion} />
    </section>
  );
}

const SHOPPER_NOTE =
  'The app can’t show the shopper this yet, but it’s theirs to read, so write it for them.';

function ListSent({ suggestion }: { suggestion: Suggestion }) {
  const now = suggestion.lookup?.ingredients;
  if (!now || now.fingerprint === suggestion.label_fingerprint) return null;
  return (
    <p className="banner">
      The list has changed since this was sent
      {suggestion.label_source && suggestion.label_date
        ? ` (${listOrigin(suggestion.label_source, suggestion.label_date)})`
        : ''}
      . The evidence may be about the old recipe.
    </p>
  );
}

function PreCheckPart({
  suggestion,
  check,
  undecided,
  refresh,
}: {
  suggestion: Suggestion;
  check: CheckNow;
  undecided: boolean;
  refresh: Refresh;
}) {
  const { busy, error, go } = useAction();
  const { ai_check: stored, ai_checked_at: at, ai_check_error: failed } = suggestion;
  const again = async () => {
    const { outcome } = await checkAgain(suggestion.id);
    await refresh({
      text: {
        checked: 'Checked.',
        failed: 'The check failed. The reason is above.',
        skipped:
          'A check is already running, or this was decided meanwhile. Look again in a minute.',
      }[outcome],
      ok: outcome === 'checked',
    });
  };
  return (
    <div className="stack">
      <div className="between">
        <h3>AI pre-check</h3>
        {undecided && (
          <button
            type="button"
            className="button button-small"
            disabled={busy}
            onClick={() => void go(again)}
          >
            {busy ? 'Checking… this can take a minute' : stored ? 'Check again' : 'Check now'}
          </button>
        )}
      </div>
      {check.kind === 'none' && (
        <p className="muted">
          This hasn’t been pre-checked. {failed === null ? '' : `The last try failed: ${failed}`}
        </p>
      )}
      {check.kind !== 'none' &&
        check.review.checks.map((c, i) => (
          <CheckLine key={i} ok={c.status === 'ok'}>
            {c.text}
          </CheckLine>
        ))}
      {stored && failed !== null && (
        <p className="small muted">Checking it again failed: {failed}</p>
      )}
      {stored && at && (
        <p className="small muted">
          {stored.checkedWith.model
            ? `Read by ${modelName(stored.checkedWith.model)} on ${dayMonthYear(at)} (check version ${stored.version}).`
            : `Checked on ${dayMonthYear(at)} (version ${stored.version}). There was nothing for AI to read.`}{' '}
          {check.kind === 'fresh' &&
            (check.same
              ? 'The rules say the same today.'
              : 'The lines above are from today’s list, rules and ingredient database, which say something else than then.')}
          {undecided &&
            check.kind === 'stored' &&
            'The list or the ingredient database has changed since, so these lines are from then. Check again to see today’s.'}
        </p>
      )}
      <Problem text={error} />
    </div>
  );
}

/** What the pre-check suggests, as the mockup shows it. */
function Suggested({ review }: { review: Review }) {
  return (
    <div className="suggested">
      <h3>{review.title}</h3>
      {review.rules.map((suggested, i) => {
        const { label, tone } = directionPill(suggested.direction);
        return (
          <div key={i} className="stack">
            <Facts rows={suggested.rows} />
            <div className="row">
              <Pill tone={tone}>{label}</Pill>
            </div>
            {suggested.quote !== '' && (
              <p className="small muted wrap">From the evidence: “{suggested.quote}”</p>
            )}
          </div>
        );
      })}
      {review.rules.length === 0 && (
        <p>
          {review.action === 'update_list'
            ? 'The package says something our list doesn’t, so the list probably needs a new label photo. Then rules checked against the old list need checking again.'
            : review.action === 'ask_for_evidence'
              ? 'What was sent can’t settle it. Ask for more, or reject it.'
              : 'Nothing in the evidence can become a rule as it is.'}
        </p>
      )}
    </div>
  );
}

function Choices({
  review,
  product,
  choose,
}: {
  review: Review | null;
  product: ReadProduct | null;
  choose: (open: Open) => void;
}) {
  const suggested = review?.rules.length ?? 0;
  const canWrite = product !== null && product.places.length > 0;
  return (
    <div className="stack">
      <div className="row">
        {suggested > 0 ? (
          <button
            type="button"
            className="button button-primary"
            disabled={!canWrite}
            onClick={() => choose('approve')}
          >
            {suggested === 1 ? 'Review and approve the rule' : 'Review and approve the rules'}
          </button>
        ) : (
          <button
            type="button"
            className="button"
            disabled={!canWrite}
            onClick={() => choose('approve')}
          >
            Write a rule
          </button>
        )}
        <button type="button" className="button" onClick={() => choose('info')}>
          Ask for more info
        </button>
        <button type="button" className="button button-danger" onClick={() => choose('reject')}>
          Reject
        </button>
        <button type="button" className="link-button" onClick={() => choose('done')}>
          Close without a rule
        </button>
      </div>
      {!canWrite && (
        <p className="small muted">
          {product === null
            ? 'There’s no rule to make: we don’t have this product’s ingredient list.'
            : 'There’s no rule to make: nothing on this list can come from more than one kind of place.'}
        </p>
      )}
    </div>
  );
}

const DECIDED: Record<Exclude<Status, 'pending'>, string> = {
  approved: 'Approved.',
  rejected: 'Rejected.',
  needs_info: 'Waiting for more information.',
  done: 'Closed without a rule.',
};

function Decided({ suggestion, refresh }: { suggestion: Suggestion; refresh: Refresh }) {
  const { busy, error, go } = useAction();
  const { status, decision_notes: note, rules } = suggestion;
  if (status === 'pending') return null;
  const live = rules.filter((r) => r.status === 'active').length;
  return (
    <div className="stack">
      <div role="status" className={`banner between ${status === 'approved' ? 'banner-ok' : ''}`}>
        <span className="wrap">
          {DECIDED[status]}
          {status === 'approved' &&
            ` ${live === 1 ? '1 rule is' : `${live} rules are`} active from it.`}
          {note !== null && ` “${note}”`}
        </span>
        <button
          type="button"
          className="button button-small"
          disabled={busy}
          onClick={() =>
            void go(async () => {
              const { retired } = await reopen(suggestion.id);
              await refresh({
                text:
                  retired.length === 0
                    ? 'Undone. It’s waiting for review again.'
                    : 'Undone. Its rules are retired, which phones hear about once you publish, in Brand & product rules.',
                ok: true,
              });
            })
          }
        >
          Undo
        </button>
      </div>
      <Problem text={error} />
    </div>
  );
}

function History({ suggestion }: { suggestion: Suggestion }) {
  const { actions, status } = suggestion;
  if (actions.length === 0) return null;
  return (
    <details>
      <summary className="label">History ({STATUS_LABELS[status]})</summary>
      <ul className="stack" style={{ paddingTop: 8 }}>
        {actions.map((a) => (
          <li key={a.id} className="small wrap">
            {dayMonthYear(a.at)}: {ACTIONS[a.action] ?? a.action}
            {a.note !== null && ` “${a.note}”`}
          </li>
        ))}
      </ul>
    </details>
  );
}
