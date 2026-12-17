import { useMemo, useState } from 'react';
import { namesFrom, printedBarcode } from '@isitfoods/engine';
import { dismissLabel, markListChangeSeen, publishLabel, recheckRule } from '../api/client.ts';
import type { LabelListChange, LabelPhotoWaiting, Recheck } from '../api/types.ts';
import type { AdminData } from '../App.tsx';
import {
  CurrentList,
  Diff,
  NoteForm,
  Photo,
  Pill,
  Problem,
  useAction,
} from '../components/pieces.tsx';
import { RuleEditor } from '../components/RuleEditor.tsx';
import { dayMonthYear, listOrigin, todayUtc } from '../model/format.ts';
import {
  brandProductsChanged,
  listChanges,
  overdueNote,
  ownRechecks,
} from '../model/label-changes.ts';
import { productTitle } from '../model/queue.ts';
import { readProduct, sourceRule } from '../model/review.ts';

export function LabelChangesScreen({
  data,
  reload,
}: {
  data: AdminData;
  reload: () => Promise<void>;
}) {
  const [notice, setNotice] = useState<{ text: string; ok: boolean } | null>(null);
  const { rechecks, photos } = data.changes;
  const own = ownRechecks(rechecks, data.rules);
  const ofBrands = brandProductsChanged(data.rules);
  const { unseen, seen } = listChanges(data.changes);
  const overdue = overdueNote(data.changes);
  const done = async (text: string, ok = true) => {
    setNotice({ text, ok });
    await reload();
  };
  return (
    <>
      <div className="page-head">
        <h1>Label changes</h1>
        <p className="muted">
          Rules whose product’s list has changed, and label photos waiting for you.
        </p>
      </div>
      {notice !== null && (
        <p role="status" className={notice.ok ? 'banner banner-ok' : 'banner'}>
          {notice.text}
        </p>
      )}
      {overdue !== null && <p className="banner">{overdue}</p>}
      <ChangedWithoutYou unseen={unseen} seen={seen} done={done} />
      <h2>Rules to check again</h2>
      {own.length === 0 && (
        <p className="empty">
          Every active {ofBrands > 0 ? 'product rule' : 'rule'} matches its list.
        </p>
      )}
      {ofBrands > 0 && (
        <p className="muted">
          Brand rules have {ofBrands === 1 ? '1 product' : `${ofBrands} products`} with another list
          now. {ofBrands === 1 ? 'It waits' : 'They wait'} in the <a href="#queue">review queue</a>,
          on their brand rule’s card.
        </p>
      )}
      {own.map((r) => (
        <RecheckCard key={`${r.rule_id}/${r.barcode}`} recheck={r} data={data} done={done} />
      ))}
      <h2>Label photos waiting</h2>
      <p className="muted">
        Each would change a product’s list, or be its first. Nobody else sees it until you publish
        it. Publishing one settles other shoppers’ photos of the same list too.
      </p>
      {photos.length === 0 && <p className="empty">No label photo is waiting.</p>}
      {photos.map((p) => (
        <PhotoCard key={p.id} photo={p} done={done} />
      ))}
    </>
  );
}

/**
 * The lists two shoppers' photos published by themselves, before the owner approved each one (step
 * 6.1b, 2026-12-17). Nothing adds to them any more, so with none there's nothing to show.
 */
function ChangedWithoutYou({
  unseen,
  seen,
  done,
}: {
  unseen: LabelListChange[];
  seen: LabelListChange[];
  done: (message: string, ok?: boolean) => Promise<void>;
}) {
  if (unseen.length === 0 && seen.length === 0) return null;
  return (
    <>
      <h2>Lists shoppers’ photos changed</h2>
      <p className="muted">
        Two shoppers’ photos published these before you approved each list yourself. Now every new
        or changed list waits for you, under Label photos waiting.
      </p>
      {unseen.map((c) => (
        <ListChangeCard key={c.id} change={c} done={done} />
      ))}
      {seen.length > 0 && (
        <details>
          <summary>Seen lately ({seen.length})</summary>
          {seen.map((c) => (
            <ListChangeCard key={c.id} change={c} done={done} />
          ))}
        </details>
      )}
    </>
  );
}

function RecheckCard({
  recheck,
  data,
  done,
}: {
  recheck: Recheck;
  data: AdminData;
  done: (message: string, ok?: boolean) => Promise<void>;
}) {
  const [checking, setChecking] = useState(false);
  const { lookup, checked_text: before } = recheck;
  const kb = data.release.knowledgeBase;
  const names = namesFrom(kb);
  const row = data.rules.find((r) => r.id === recheck.rule_id);
  const product = useMemo(() => readProduct(lookup, data.rules, kb), [lookup, data.rules, kb]);
  if (!row) return null;
  const rule = sourceRule(row);
  const within = rule.within === undefined ? '' : ` (in ${names.inSentence(rule.within)})`;
  const now = lookup.ingredients?.text ?? '';
  return (
    <section className="card">
      <div className="between">
        <div className="stack">
          <h2 className="wrap">
            {names.entry(rule.ingredient)}
            {within}: {names.said(rule)}
          </h2>
          <span className="muted">{productTitle(lookup.product, recheck.barcode)}</span>
        </div>
        <Pill tone="new">List changed</Pill>
      </div>
      <div className="tiles">
        <div className="tile">
          <span className="label">Checked against, {dayMonthYear(recheck.checked_at)}</span>
          {before === null ? (
            <p className="muted">We didn’t keep that list.</p>
          ) : (
            <p className="list-text">
              <Diff before={before} after={now} side="before" />
            </p>
          )}
        </div>
        <div className="tile">
          <CurrentList lookup={lookup}>
            {before !== null && <Diff before={before} after={now} side="after" />}
          </CurrentList>
        </div>
      </div>
      <p className="muted">
        Until it’s checked again, the ingredient is what the label and the database say.
      </p>
      {!checking && (
        <div className="row">
          {rule.scope === 'product' && (
            <button
              type="button"
              className="button"
              disabled={product === null}
              onClick={() => setChecking(true)}
            >
              Check it against this list
            </button>
          )}
          <a href="#rules">{rule.scope === 'product' ? 'Retire it instead' : 'Retire it'}</a>
        </div>
      )}
      {checking && product && (
        <RuleEditor
          release={data.release}
          product={product}
          shopperEvidence={null}
          photoShown={false}
          listChanged
          existing={rule}
          start={{
            rules: [
              {
                ingredient: rule.ingredient,
                within: rule.within ?? null,
                comesFrom: rule.comesFrom,
                ...(rule.usesAll && { usesAll: rule.usesAll }),
              },
            ],
            kind: rule.evidence.kind,
            date: '',
          }}
          action="It still holds"
          today={todayUtc(new Date())}
          submit={async (_, sent) => {
            await recheckRule(rule.id, recheck.barcode, sent);
            await done(
              'Checked. Phones hear that it holds again once you publish, in Brand & product rules.',
            );
          }}
          cancel={(changed) => {
            setChecking(false);
            if (changed !== null) void done(changed, false);
          }}
        />
      )}
    </section>
  );
}

function PhotoCard({
  photo,
  done,
}: {
  photo: LabelPhotoWaiting;
  done: (message: string, ok?: boolean) => Promise<void>;
}) {
  // What's ticked, for this photo beside this list: if either changes, it's unticked.
  const [wholeFor, setWholeFor] = useState<string | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const [dismissing, setDismissing] = useState(false);
  const { busy, error, go } = useAction();
  const { lookup } = photo;
  const before = lookup.ingredients?.text ?? null;
  const beside = `${photo.photo_path}/${lookup.ingredients?.fingerprint ?? ''}`;
  const onScreen = shown === photo.photo_path;
  const whole = onScreen && wholeFor === beside;
  return (
    <section className="card">
      <div className="between">
        <div className="stack">
          <h2 className="wrap">{productTitle(lookup.product, photo.barcode)}</h2>
          <span className="muted">
            Barcode {photo.barcode.replace(/^0+(?=\d{12})/, '')} · photo from{' '}
            {dayMonthYear(photo.created_at)}
          </span>
        </div>
        <Pill tone="new">{before === null ? 'First list' : 'Changed list'}</Pill>
      </div>
      <div className="split">
        <Photo
          bucket="label-photos"
          path={photo.photo_path}
          alt="The label photo"
          onShown={() => setShown(photo.photo_path)}
        />
        <div className="stack" style={{ flex: '1 1 260px' }}>
          <span className="label">What the photo says</span>
          <p className="list-text">
            {before === null ? (
              photo.text
            ) : (
              <Diff before={before} after={photo.text} side="after" />
            )}
          </p>
        </div>
        <div className="stack" style={{ flex: '1 1 260px' }}>
          <span className="label">What shoppers see now</span>
          <CurrentList lookup={lookup}>
            {before !== null && <Diff before={before} after={photo.text} side="before" />}
          </CurrentList>
        </div>
      </div>
      <p className="muted">
        Publishing shows the photo’s list to everyone, dated {dayMonthYear(photo.created_at)}.{' '}
        {photo.rules > 0 &&
          `${photo.rules === 1 ? '1 rule was' : `${photo.rules} rules were`} checked against another list and won’t count until checked again.`}
      </p>
      <label className="option">
        <input
          type="checkbox"
          checked={whole}
          disabled={!onScreen}
          onChange={(event) => setWholeFor(event.target.checked ? beside : null)}
        />
        <span>
          I opened the photo. It’s this product, the whole ingredient list is in it, and every word
          above is what it says.
        </span>
      </label>
      <Problem text={error} />
      {!dismissing && (
        <div className="row">
          <button
            type="button"
            className="button button-primary"
            disabled={!whole || busy}
            onClick={() =>
              void go(async () => {
                const { current } = await publishLabel(
                  photo.id,
                  lookup.ingredients?.fingerprint ?? null,
                );
                await done(
                  current
                    ? 'Published. Shoppers see this list now.'
                    : 'Published, but a newer list is still the one shoppers see.',
                );
              })
            }
          >
            {busy ? 'Working…' : 'Publish this list'}
          </button>
          <button
            type="button"
            className="button button-danger"
            disabled={busy}
            onClick={() => setDismissing(true)}
          >
            Turn it down
          </button>
        </div>
      )}
      {dismissing && (
        <NoteForm
          label="What’s wrong with it"
          hint="It stops counting as a photo of this list. Only you can read this."
          action="Turn it down"
          danger
          run={async (note) => {
            await dismissLabel(photo.id, note);
            await done('Turned down.');
          }}
          cancel={() => setDismissing(false)}
        />
      )}
    </section>
  );
}

function ListChangeCard({
  change,
  done,
}: {
  change: LabelListChange;
  done: (message: string, ok?: boolean) => Promise<void>;
}) {
  const { busy, error, go } = useAction();
  const { before, lookup } = change;
  const current = lookup.ingredients?.fingerprint === change.fingerprint;
  return (
    <section className="card">
      <div className="between">
        <div className="stack">
          <h2 className="wrap">{productTitle(lookup.product, change.barcode)}</h2>
          <span className="muted">
            Barcode {printedBarcode(change.barcode)} · published {dayMonthYear(change.changed_at)}
            {change.seen_at !== null && ` · seen ${dayMonthYear(change.seen_at)}`}
          </span>
        </div>
        <Pill tone={change.seen_at === null ? 'new' : 'neutral'}>
          {before === null ? 'First list' : 'Changed list'}
        </Pill>
      </div>
      <div className="split">
        {change.photos.map((path, i) => (
          <Photo key={path} bucket="label-photos" path={path} alt={`Shopper ${i + 1}’s photo`} />
        ))}
        {change.photos.length === 0 && <p className="muted">The photos aren’t kept any more.</p>}
        <div className="stack" style={{ flex: '1 1 260px' }}>
          <span className="label">What the photos say</span>
          <p className="list-text">
            {before === null ? (
              change.text
            ) : (
              <Diff before={before.text} after={change.text} side="after" />
            )}
          </p>
        </div>
        <div className="stack" style={{ flex: '1 1 260px' }}>
          <span className="label">
            {before === null
              ? 'Before'
              : `Before: ${listOrigin(before.source, before.source_date)}`}
          </span>
          <p className="list-text">
            {before === null ? (
              <span className="muted">The product had no list.</span>
            ) : (
              <Diff before={before.text} after={change.text} side="before" />
            )}
          </p>
        </div>
      </div>
      <p className="muted">
        {current ? 'Shoppers see this list now.' : 'A newer list has replaced it since.'}{' '}
        {change.rules > 0 &&
          `${change.rules === 1 ? '1 rule was' : `${change.rules} rules were`} checked against another list and won’t count until checked again, in Rules to check again below.`}
      </p>
      <Problem text={error} />
      {change.seen_at === null && (
        <div className="row">
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() =>
              void go(async () => {
                await markListChangeSeen(change.id);
                await done('Marked as seen.');
              })
            }
          >
            {busy ? 'Working…' : 'Mark as seen'}
          </button>
        </div>
      )}
    </section>
  );
}

/** One side of two lists, with the words only it has marked. */
