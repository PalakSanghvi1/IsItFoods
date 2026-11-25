import { useState } from 'react';
import { reviewWord, unreviewWord } from '../api/client.ts';
import type { AdminData } from '../App.tsx';
import { Pill, Problem, useAction } from '../components/pieces.tsx';
import { dayMonthYear } from '../model/format.ts';
import { productTitle } from '../model/queue.ts';
import { productsWith, type UnknownIngredient } from '../model/unrecognized.ts';

interface Shared {
  data: AdminData;
  reload: () => Promise<void>;
}

export function Ingredients({ unknown, ...shared }: { unknown: UnknownIngredient[] } & Shared) {
  const waiting = unknown.filter((u) => u.review === null);
  const reviewed = unknown.filter((u) => u.review !== null);
  return (
    <>
      <div className="page-head">
        <h1>Ingredients</h1>
        <p className="muted">
          Words our ingredient database doesn’t have, on the label photos shoppers sent and the
          products they sent suggestions about. A product with one shows Incomplete, unless another
          ingredient makes it No or its list says what the word is.
        </p>
      </div>
      {waiting.length === 0 && (
        <p className="empty">
          {reviewed.length === 0
            ? 'Every ingredient on those lists is in the database.'
            : 'No word is waiting for you.'}
        </p>
      )}
      {waiting.map((item) => (
        <section key={item.key} className="card">
          <UnknownDetail unknown={item} {...shared} />
        </section>
      ))}
      {reviewed.length > 0 && <h2>Reviewed, still not in the database</h2>}
      {reviewed.map((item) => (
        <section key={item.key} className="card">
          <UnknownDetail unknown={item} {...shared} />
        </section>
      ))}
      {unknown.length > 0 && (
        <p className="small muted">
          The database is the JSON in packages/engine/data, with{' '}
          {shared.data.release.knowledgeBase.ingredients.length} entries. Add an entry or a spelling
          there in a pull request, then run npm run kb:publish, and it goes from this list.
        </p>
      )}
    </>
  );
}

export function WordPill({ unknown }: { unknown: UnknownIngredient }) {
  return unknown.review === null ? <Pill tone="new">New ingredient</Pill> : <Pill>Reviewed</Pill>;
}

/** A word we don't have, and the lists it's on. */
export function UnknownDetail({ unknown, data, reload }: { unknown: UnknownIngredient } & Shared) {
  const { name, kind, foundIn } = unknown;
  const products = productsWith(unknown);
  return (
    <>
      <div className="between">
        <div className="stack">
          <h2 className="wrap">“{name}”</h2>
          <span className="muted">
            On {products === 1 ? '1 product' : `${products} products`}
            {kind === 'part' ? ', as part of an ingredient we know' : ''}
          </span>
        </div>
        <WordPill unknown={unknown} />
      </div>
      <ul className="stack">
        {foundIn.slice(0, 5).map((found) => (
          <li key={`${found.barcode}/${found.date}/${found.from}/${found.text}`} className="tile">
            <span className="label">
              {found.from === 'label_photo' ? 'Label photo' : 'A suggestion’s product'},{' '}
              {dayMonthYear(found.date)}
            </span>
            <span>{productTitle(found.product, found.barcode)}</span>
            <p className="list-text">
              <Marked text={found.text} words={found.printed} />
            </p>
          </li>
        ))}
      </ul>
      {foundIn.length > 5 && <p className="small muted">And {foundIn.length - 5} more lists.</p>}
      <p className="small muted">
        Check the photo or the package first: it can be a misread. Reviewed takes the word off your
        queue and changes no verdict: it’s missing until the published ingredient database has it.
      </p>
      {data.reviewed === null ? (
        <p className="small muted">Reviewing words needs a newer database: npm run db:push.</p>
      ) : (
        // A new one for each word and each review of it, so a note never carries over.
        <Review
          key={`${unknown.key}/${unknown.review?.id ?? ''}`}
          unknown={unknown}
          reload={reload}
        />
      )}
    </>
  );
}

function Review({ unknown, reload }: { unknown: UnknownIngredient; reload: () => Promise<void> }) {
  const [note, setNote] = useState('');
  const { busy, error, go } = useAction();
  const { review } = unknown;
  if (review !== null) {
    return (
      <div className="panel">
        <p className="wrap">
          Reviewed {dayMonthYear(review.reviewed_at)}
          {review.note === null ? '.' : `: “${review.note}”`}
        </p>
        <Problem text={error} />
        <div className="row">
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() =>
              void go(async () => {
                await unreviewWord(review.id);
                await reload();
              })
            }
          >
            {busy ? 'Working…' : 'Put it back on the queue'}
          </button>
        </div>
      </div>
    );
  }
  return (
    <form
      className="panel"
      onSubmit={(event) => {
        event.preventDefault();
        void go(async () => {
          await reviewWord(unknown.key, unknown.name, note.trim());
          await reload();
        });
      }}
    >
      <label className="field">
        <span>Note, if you want one (only you can read it)</span>
        <textarea
          className="input"
          value={note}
          maxLength={2000}
          disabled={busy}
          onChange={(event) => setNote(event.target.value)}
        />
      </label>
      <Problem text={error} />
      <div className="row">
        <button type="submit" className="button button-primary" disabled={busy}>
          {busy ? 'Working…' : 'Reviewed'}
        </button>
      </div>
    </form>
  );
}

function Marked({ text, words }: { text: string; words: string }) {
  const at = text.toLowerCase().indexOf(words.toLowerCase());
  if (at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <mark>{text.slice(at, at + words.length)}</mark>
      {text.slice(at + words.length)}
    </>
  );
}
