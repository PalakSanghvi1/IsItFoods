import { useMemo, useState } from 'react';
import { namesFrom, type KnowledgeBase, type SourceRule } from '@isitfoods/engine';
import { ApiError, publishRules } from '../api/client.ts';
import type { BrandRuleRow, RuleRow } from '../api/types.ts';
import type { AdminData } from '../App.tsx';
import { Pill, Problem, useAction } from '../components/pieces.tsx';
import {
  brandChangesLine,
  byBrandRule,
  nextRelease,
  publication,
  whatChanged,
  type BrandChanges,
} from '../model/publication.ts';
import { productTitle } from '../model/queue.ts';
import { saidBy } from '../model/review.ts';

/** The rules phones don't have as they are here, and the button that sends them. */
export function Publish({
  data,
  say,
  reload,
}: {
  data: AdminData;
  /** What came of it, shown after this is gone: `done` when it was published. */
  say: (text: string, done: boolean) => void;
  reload: () => Promise<void>;
}) {
  const { release, rules } = data;
  // Worked out once for each time the rules are loaded: there can be thousands.
  const {
    changes: all,
    brands,
    others,
  } = useMemo(() => {
    const changes = publication(rules, release.rules);
    return { changes, ...byBrandRule(changes, rules) };
  }, [rules, release]);
  const anything = all.toAdd.length + all.toChange.length + all.toRemove.length > 0;
  const next = useMemo(
    () => (anything ? nextRelease(rules, release) : null),
    [anything, rules, release],
  );
  if (next === null) return null;
  const { toAdd, toChange, toRemove } = others;
  const kb = release.knowledgeBase;
  const rows = new Map(rules.map((r) => [r.id, r]));
  const line = (id: string) => {
    const row = rows.get(id);
    if (row) return { text: ruleText(row, kb), stale: isStale(row) };
    const old = release.rules.find((r) => r.id === id);
    return { text: old ? releasedText(old, kb) : 'A rule that isn’t here any more', stale: false };
  };
  const changes = (id: string) => {
    const [row, old] = [rows.get(id), release.rules.find((r) => r.id === id)];
    return row && old ? whatChanged(row, old, kb) : [];
  };
  return (
    <section className="card">
      <h2>Not on phones yet</h2>
      <ul className="stack">
        {brands.map((changed) => (
          <BrandLine
            key={changed.brandRuleId}
            changed={changed}
            brand={data.brandRules?.find((b) => b.id === changed.brandRuleId) ?? null}
            rows={rows}
            kb={kb}
            changes={changes}
          />
        ))}
        {toAdd.map((id) => (
          <Line key={id} label="Add" {...line(id)} />
        ))}
        {toChange.map((id) => (
          <Line key={id} label="Change" {...line(id)} changed={changes(id)} />
        ))}
        {toRemove.map((id) => (
          <Line key={id} label="Take away" text={line(id).text} stale={false} />
        ))}
      </ul>
      {next.problems.map((problem) => (
        <p key={problem} className="banner">
          It can’t be published: {problem}.
        </p>
      ))}
      <Send
        key={`${release.version}/${next.version}`}
        basedOn={release.version}
        version={next.version}
        blocked={next.problems.length > 0}
        say={say}
        reload={reload}
      />
    </section>
  );
}

/** One try at sending one version: its id goes with it however often it's sent. */
function Send({
  basedOn,
  version,
  blocked,
  say,
  reload,
}: {
  basedOn: string;
  version: string;
  blocked: boolean;
  say: (text: string, done: boolean) => void;
  reload: () => Promise<void>;
}) {
  const [requestId] = useState(() => crypto.randomUUID());
  const { busy, error, go } = useAction();
  const send = async () => {
    try {
      await publishRules({ request_id: requestId, based_on: basedOn, version });
      say(
        'Published. Phones get it when the app is opened or comes back to the front, and every half hour while it’s open.',
        true,
      );
    } catch (e) {
      if (!(e instanceof ApiError && e.changed)) throw e;
      say(e.message, false);
    }
    await reload();
  };
  return (
    <>
      <Problem text={error} />
      <div className="row">
        <button
          type="button"
          className="button button-primary"
          disabled={busy || blocked}
          onClick={() => void go(send)}
        >
          {busy ? 'Publishing…' : 'Publish to phones'}
        </button>
      </div>
    </>
  );
}

function Line({
  label,
  text,
  stale,
  changed = [],
}: {
  label: string;
  text: string;
  stale: boolean;
  changed?: string[];
}) {
  const notes = [
    ...changed,
    ...(stale
      ? [
          'A list it was checked against has changed. It doesn’t count there until it’s checked again.',
        ]
      : []),
  ];
  return (
    <li className="wrap">
      <Pill tone="neutral">{label}</Pill> {text}
      {notes.length > 0 && <span className="small muted"> {notes.join(' ')}</span>}
    </li>
  );
}

/** A brand rule's products in one line, with each of them on demand. */
function BrandLine({
  changed,
  brand,
  rows,
  kb,
  changes,
}: {
  changed: BrandChanges;
  brand: BrandRuleRow | null;
  rows: ReadonlyMap<string, RuleRow>;
  kb: KnowledgeBase;
  changes: (id: string) => string[];
}) {
  const [open, setOpen] = useState(false);
  const { toAdd, toChange, toRemove } = changed;
  const stale = [...toAdd, ...toChange].filter((id) => isStale(rows.get(id)!)).length;
  const product = (id: string) => {
    const row = rows.get(id)!;
    return { text: productTitle(row.product, row.scope_id), stale: isStale(row) };
  };
  return (
    <li className="wrap">
      <Pill tone="neutral">Brand rule</Pill>{' '}
      {brand !== null &&
        `${brand.name}: ${fact(brand.ingredient_id, brand.within_ingredient_id, saidBy(brand, kb), kb)}. `}
      <strong>{brandChangesLine(changed)}</strong>
      {stale > 0 && (
        <span className="small muted">
          {' '}
          {stale} of them {stale === 1 ? 'has' : 'have'} another list now, and{' '}
          {stale === 1 ? 'doesn’t' : 'don’t'} count until checked again.
        </span>
      )}
      <details onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary className="small">The products</summary>
        {open && (
          <ul className="stack product-list">
            {toAdd.map((id) => (
              <Line key={id} label="Add" {...product(id)} />
            ))}
            {toChange.map((id) => (
              <Line key={id} label="Change" {...product(id)} changed={changes(id)} />
            ))}
            {toRemove.map((id) => (
              <Line key={id} label="Take away" text={product(id).text} stale={false} />
            ))}
          </ul>
        )}
      </details>
    </li>
  );
}

const isStale = (row: RuleRow) => row.labels.some((l) => l.current_fingerprint !== l.fingerprint);

function ruleText(row: RuleRow, kb: KnowledgeBase): string {
  const where =
    row.scope === 'product'
      ? productTitle(row.product, row.scope_id)
      : `${row.scope} ${row.scope_id}`;
  return `${where}: ${fact(row.ingredient_id, row.within_ingredient_id, saidBy(row, kb), kb)}`;
}

function releasedText(rule: SourceRule, kb: KnowledgeBase): string {
  return `${rule.scopeId}: ${fact(rule.ingredient, rule.within ?? null, namesFrom(kb).said(rule), kb)}`;
}

function fact(ingredient: string, within: string | null, from: string, kb: KnowledgeBase) {
  const names = namesFrom(kb);
  const inside = within === null ? '' : ` (in ${names.inSentence(within)})`;
  return `${names.entry(ingredient)}${inside} from ${from}`;
}
