import { useId, useMemo, useState } from 'react';
import {
  approvalKey,
  checkApproval,
  type ApprovalCheck,
  type ApprovalEvidence,
  type ApprovalRule,
  type EvidenceKind,
  type KnowledgeBase,
  type KnowledgeBaseRelease,
  type SourceRule,
} from '@isitfoods/engine';
import { ApiError, type SentApproval } from '../api/client.ts';
import type { Evidence } from '../api/types.ts';
import { directionPill } from '../model/queue.ts';
import {
  approvalContext,
  categoryLabel,
  presetName,
  saidSources,
  spotsOn,
  type ReadProduct,
  type Spot,
} from '../model/review.ts';
import { messageOf, Pill, Problem, VerdictPill } from './pieces.tsx';

const KINDS: { id: EvidenceKind; label: string }[] = [
  { id: 'manufacturer_statement', label: 'A statement from the maker' },
  { id: 'certification', label: 'A certification' },
  { id: 'label_qualifier', label: 'Wording printed on the label' },
  { id: 'community_report', label: 'A shopper’s word' },
];

/**
 * What the owner approves: the rules, the evidence they rest on, and what the engine makes of them.
 * The admin-review function checks it all again with its own copy of everything.
 */
export function RuleEditor({
  release,
  product,
  shopperEvidence,
  photoShown,
  listChanged,
  existing,
  withoutSuggestion = false,
  start,
  action,
  today,
  submit,
  cancel,
}: {
  release: KnowledgeBaseRelease;
  product: ReadProduct;
  shopperEvidence: Evidence | null;
  /** The shopper's photo is on screen, so it can be what a rule rests on. */
  photoShown: boolean;
  listChanged: boolean;
  /** The rule that's being checked again. */
  existing: SourceRule | null;
  /** There's no shopper's evidence, and only the barcode says which product it's for. */
  withoutSuggestion?: boolean;
  start: { rules: ApprovalRule[]; kind: EvidenceKind | null; date: string };
  action: string;
  today: string;
  submit: (rules: ApprovalRule[], sent: SentApproval) => Promise<void>;
  /** `changed`: something isn't as it was on screen, so load it again. */
  cancel: (changed: string | null) => void;
}) {
  const kb = release.knowledgeBase;
  // One id for this editor, so sending the same approval again after a lost answer does it once.
  const [requestId] = useState(() => crypto.randomUUID());
  const [rules, setRules] = useState(start.rules);
  const [kind, setKind] = useState(start.kind);
  const [date, setDate] = useState(start.date);
  const theirs =
    existing === null &&
    !listChanged &&
    Boolean(shopperEvidence?.file_path || shopperEvidence?.link || shopperEvidence?.note);
  const [useOwn, setUseOwn] = useState(!theirs);
  const [own, setOwn] = useState({ link: '', note: '' });
  // What's ticked, for everything that was on screen then (approvalKey): any change to the list, the
  // release, the rules, what they'd do, or the evidence unticks it.
  const [confirmed, setConfirmed] = useState<ReadonlySet<string>>(new Set());
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const evidence: ApprovalEvidence = {
    kind,
    date,
    photo: Boolean(shopperEvidence?.file_path),
    link: Boolean(shopperEvidence?.link),
    note: Boolean(shopperEvidence?.note),
    own: useOwn ? own : null,
  };
  const spots = useMemo(() => spotsOn(product.places, kb), [product, kb]);
  const check = checkApproval(
    rules,
    evidence,
    approvalContext(product, kb, today, { listChanged, existing }),
  );
  const key = approvalKey(
    check,
    product.list,
    release.version,
    evidence,
    existing ? null : shopperEvidence,
    withoutSuggestion ? product.product.barcode : null,
  );
  const ticked = (statement: string) => confirmed.has(`${key}${statement}`);
  const opened = openedFor === key;
  const problems = [
    ...check.problems,
    ...(!useOwn && shopperEvidence?.file_path && !photoShown
      ? ['The shopper’s photo isn’t on screen, so nothing can rest on it. Add what you found.']
      : []),
  ];
  const ready =
    problems.length === 0 &&
    check.rules.every((r) => ticked(r.statement)) &&
    (!check.needsConfirmedEvidence || opened);

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await submit(
        check.rules.map((r) => r.rule),
        {
          request_id: requestId,
          evidence: { kind, date, own: useOwn ? own : null },
          confirmed: check.rules.map((r) => r.statement),
          opened,
          key,
          note: note.trim() === '' ? null : note.trim(),
        },
      );
    } catch (e) {
      if (e instanceof ApiError && e.changed) return cancel(e.message);
      setError(messageOf(e));
      setBusy(false);
    }
  };

  return (
    <form
      className="panel"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready && !busy) void send();
      }}
    >
      <h3>
        {existing
          ? 'Check the rule against the new list'
          : withoutSuggestion
            ? 'What the rule says'
            : 'What you’re approving'}
      </h3>

      {/* Until it's known how storing went, so nothing typed meanwhile is lost with the form. */}
      <fieldset className="panel-fields" disabled={busy}>
        {rules.map((rule, i) => (
          <RuleBox
            key={i}
            rule={rule}
            spots={spots}
            release={release}
            fixed={existing !== null}
            change={(next) => setRules(rules.map((r, j) => (j === i ? next : r)))}
            remove={rules.length > 1 ? () => setRules(rules.filter((_, j) => j !== i)) : null}
          />
        ))}
        {existing === null && spots.length > 0 && (
          <div>
            <button
              type="button"
              className="button button-small"
              onClick={() => {
                const free =
                  spots.find(
                    (s) =>
                      !rules.some((r) => r.ingredient === s.ingredient && r.within === s.within),
                  ) ?? spots[0]!;
                setRules([
                  ...rules,
                  { ingredient: free.ingredient, within: free.within, comesFrom: [] },
                ]);
              }}
            >
              Add another rule
            </button>
          </div>
        )}

        <EvidenceFields
          kind={kind}
          setKind={setKind}
          date={date}
          setDate={setDate}
          today={today}
          choice={!withoutSuggestion}
          theirs={theirs}
          useOwn={useOwn}
          setUseOwn={setUseOwn}
          own={own}
          setOwn={setOwn}
        />

        <Effects check={check} release={release} />

        {check.rules.map((r, i) => (
          <div className="stack" key={i}>
            <label className="option statement">
              <input
                type="checkbox"
                checked={ticked(r.statement)}
                onChange={(event) => {
                  const next = new Set(confirmed);
                  if (event.target.checked) next.add(`${key}${r.statement}`);
                  else next.delete(`${key}${r.statement}`);
                  setConfirmed(next);
                }}
              />
              <span>
                <strong>The evidence says this about this product, for every place named:</strong>
                <br />
                {r.statement}
              </span>
            </label>
            {r.related.map((other) => (
              <p key={other.ruleId} className="small muted">
                {other.text}
              </p>
            ))}
          </div>
        ))}
        {check.needsConfirmedEvidence && (
          <label className="option">
            <input
              type="checkbox"
              checked={opened}
              onChange={(event) => setOpenedFor(event.target.checked ? key : null)}
            />
            <span>
              It could make a verdict less strict. I opened the evidence, and it really is from who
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

      {problems.length > 0 && (
        <ul className="stack" aria-label="What’s missing">
          {problems.map((p) => (
            <li key={p} className="banner">
              {p}
            </li>
          ))}
        </ul>
      )}
      <Problem text={error} />
      <div className="row">
        <button type="submit" className="button button-primary" disabled={!ready || busy}>
          {busy ? 'Working…' : action}
        </button>
        <button type="button" className="button" disabled={busy} onClick={() => cancel(null)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function RuleBox({
  rule,
  spots,
  release,
  fixed,
  change,
  remove,
}: {
  rule: ApprovalRule;
  spots: Spot[];
  release: KnowledgeBaseRelease;
  fixed: boolean;
  change: (rule: ApprovalRule) => void;
  remove: (() => void) | null;
}) {
  const kb = release.knowledgeBase;
  const entry = kb.ingredients.find((i) => i.id === rule.ingredient);
  const value = `${rule.ingredient}/${rule.within ?? ''}`;
  const known = spots.some((s) => `${s.ingredient}/${s.within ?? ''}` === value);
  return (
    <div className="rule-box">
      <div className="between">
        <label className="field">
          <span>Ingredient</span>
          <select
            className="input"
            value={value}
            disabled={fixed}
            onChange={(event) => {
              const spot = spots.find(
                (s) => `${s.ingredient}/${s.within ?? ''}` === event.target.value,
              );
              if (!spot) return;
              change({
                ingredient: spot.ingredient,
                within: spot.within,
                ...(spot.ingredient === rule.ingredient
                  ? saidSources(rule.comesFrom, rule.usesAll ?? false)
                  : { comesFrom: [] }),
              });
            }}
          >
            {!known && (
              <option value={value}>{entry?.name ?? rule.ingredient} (not on the list)</option>
            )}
            {spots.map((s) => (
              <option
                key={`${s.ingredient}/${s.within ?? ''}`}
                value={`${s.ingredient}/${s.within ?? ''}`}
              >
                {s.name}
              </option>
            ))}
          </select>
        </label>
        {remove && (
          <button type="button" className="button button-small" onClick={remove}>
            Remove
          </button>
        )}
      </div>
      <Sources
        ingredient={rule.ingredient}
        comesFrom={rule.comesFrom}
        usesAll={rule.usesAll ?? false}
        kb={kb}
        fixed={fixed}
        change={(comesFrom, usesAll) =>
          change({
            ingredient: rule.ingredient,
            within: rule.within,
            ...saidSources(comesFrom, usesAll),
          })
        }
      />
    </div>
  );
}

/**
 * Where an ingredient comes from, to tick: the places our database lists for it. With more than one,
 * whether that's because nobody ruled the others out, or because the maker says it uses them all.
 */
export function Sources({
  ingredient,
  comesFrom,
  usesAll,
  kb,
  fixed = false,
  change,
}: {
  ingredient: string;
  comesFrom: readonly string[];
  usesAll: boolean;
  kb: KnowledgeBase;
  fixed?: boolean;
  change: (comesFrom: string[], usesAll: boolean) => void;
}) {
  const group = useId();
  const entry = kb.ingredients.find((i) => i.id === ingredient);
  return (
    <>
      <fieldset disabled={fixed}>
        <legend>It comes from these, and nothing else</legend>
        {(entry?.mayComeFrom ?? []).map((category) => (
          <label key={category} className="option">
            <input
              type="checkbox"
              checked={comesFrom.includes(category)}
              onChange={(event) =>
                change(
                  event.target.checked
                    ? [...comesFrom, category]
                    : comesFrom.filter((c) => c !== category),
                  usesAll,
                )
              }
            />
            <span>{categoryLabel(category, kb)}</span>
          </label>
        ))}
      </fieldset>
      {(entry?.mixture || entry?.composite) && (
        <p className="small muted">
          This can hold several of these at once. Tick everything the evidence doesn’t rule out. “It
          contains milk” doesn’t say that nothing else is in there.
        </p>
      )}
      {comesFrom.length > 1 && (
        <fieldset disabled={fixed}>
          <legend>What the evidence says about the ones you ticked</legend>
          <label className="option">
            <input
              type="radio"
              name={group}
              checked={!usesAll}
              onChange={() => change([...comesFrom], false)}
            />
            <span>
              It could be any of them: the others are ruled out, and these aren’t.
              <br />
              <span className="small muted">
                Can’t confirm, for a diet that avoids only some of them.
              </span>
            </span>
          </label>
          <label className="option">
            <input
              type="radio"
              name={group}
              checked={usesAll}
              onChange={() => change([...comesFrom], true)}
            />
            <span>
              The maker says it uses all of them, and won’t say which product has which.
              <br />
              <span className="small muted">No, for a diet that avoids any of them.</span>
            </span>
          </label>
        </fieldset>
      )}
    </>
  );
}

export function EvidenceFields({
  kinds = KINDS.map((k) => k.id),
  kind,
  setKind,
  date,
  setDate,
  today,
  choice,
  theirs,
  useOwn,
  setUseOwn,
  own,
  setOwn,
}: {
  /** The kinds of evidence to choose from. */
  kinds?: readonly EvidenceKind[];
  kind: EvidenceKind | null;
  setKind: (kind: EvidenceKind | null) => void;
  date: string;
  setDate: (date: string) => void;
  today: string;
  /** It's about a suggestion, so a shopper may have sent something. */
  choice: boolean;
  theirs: boolean;
  useOwn: boolean;
  setUseOwn: (own: boolean) => void;
  own: { link: string; note: string };
  setOwn: (own: { link: string; note: string }) => void;
}) {
  return (
    <div className="rule-box">
      {choice ? (
        <fieldset>
          <legend>What it rests on</legend>
          <label className="option">
            <input
              type="radio"
              name="evidence"
              checked={!useOwn}
              disabled={!theirs}
              onChange={() => setUseOwn(false)}
            />
            <span>What the shopper sent</span>
          </label>
          <label className="option">
            <input type="radio" name="evidence" checked={useOwn} onChange={() => setUseOwn(true)} />
            <span>Something you found</span>
          </label>
        </fieldset>
      ) : (
        <h3>What it rests on</h3>
      )}
      {useOwn && (
        <div className="tiles">
          <label className="field">
            <span>Link</span>
            <input
              className="input"
              type="url"
              value={own.link}
              maxLength={2000}
              placeholder="https://"
              onChange={(event) => setOwn({ ...own, link: event.target.value })}
            />
          </label>
          <label className="field">
            <span>What it says, and where</span>
            <textarea
              className="input"
              value={own.note}
              maxLength={2000}
              onChange={(event) => setOwn({ ...own, note: event.target.value })}
            />
          </label>
        </div>
      )}
      <div className="tiles">
        <label className="field">
          <span>What it is</span>
          <select
            className="input"
            value={kind ?? ''}
            onChange={(event) => setKind((event.target.value || null) as EvidenceKind | null)}
          >
            <option value="">Choose</option>
            {KINDS.filter((k) => kinds.includes(k.id)).map((k) => (
              <option key={k.id} value={k.id}>
                {k.label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Its date</span>
          <input
            className="input"
            type="date"
            max={today}
            value={date}
            onChange={(event) => setDate(event.target.value)}
          />
        </label>
      </div>
    </div>
  );
}

function Effects({ check, release }: { check: ApprovalCheck; release: KnowledgeBaseRelease }) {
  if (check.effects.length === 0) return null;
  const kb = release.knowledgeBase;
  const directions = [...new Set(check.rules.map((r) => r.direction))];
  return (
    <div className="rule-box">
      <div className="between">
        <h3>What this product would show</h3>
        <span className="row">
          {directions.map((d) => {
            const { label, tone } = directionPill(d);
            return (
              <Pill key={d} tone={tone}>
                {label}
              </Pill>
            );
          })}
        </span>
      </div>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Diet</th>
              <th scope="col">Now</th>
              <th scope="col">With it</th>
            </tr>
          </thead>
          <tbody>
            {check.effects.map((e) => (
              <tr key={`${e.diet}/${e.preset}`}>
                <td>{presetName(e.diet, e.preset, kb)}</td>
                <td>
                  <VerdictPill verdict={e.before} />
                </td>
                <td>
                  {e.after === e.before ? (
                    <span className="muted">No change</span>
                  ) : (
                    <VerdictPill verdict={e.after} />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="small muted">
        With each preset’s settings. Other settings can differ, and the direction counts them all.
      </p>
    </div>
  );
}
