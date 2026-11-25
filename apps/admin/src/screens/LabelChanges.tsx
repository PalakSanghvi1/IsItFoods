import { useMemo, useState } from 'react';
import { namesFrom } from '@isitfoods/engine';
import { dismissLabel, publishLabel, recheckRule } from '../api/client.ts';
import type { LabelPhotoWaiting, Recheck } from '../api/types.ts';
import type { AdminData } from '../App.tsx';
import { CurrentList, NoteForm, Photo, Pill, Problem, useAction } from '../components/pieces.tsx';
import { RuleEditor } from '../components/RuleEditor.tsx';
import { diffWords } from '../model/diff.ts';
import { dayMonthYear, todayUtc } from '../model/format.ts';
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
      <h2>Rules to check again</h2>
      {rechecks.length === 0 && <p className="empty">Every active rule matches its list.</p>}
      {rechecks.map((r) => (
        <RecheckCard key={`${r.rule_id}/${r.barcode}`} recheck={r} data={data} done={done} />
      ))}
      <h2>Label photos waiting</h2>
      {photos.length === 0 && <p className="empty">No label photo is waiting.</p>}
      {photos.map((p) => (
        <PhotoCard key={p.id} photo={p} done={done} />
      ))}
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
            {within}: {names.sources(rule.comesFrom)}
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

/** One side of two lists, with the words only it has marked. */
function Diff({
  before,
  after,
  side,
}: {
  before: string;
  after: string;
  side: 'before' | 'after';
}) {
  return diffWords(before, after)
    .filter((part) => part.only === null || part.only === side)
    .map((part, i) => {
      if (part.only === 'before') return <del key={i}>{part.text}</del>;
      if (part.only === 'after') return <ins key={i}>{part.text}</ins>;
      return <span key={i}>{part.text}</span>;
    });
}
