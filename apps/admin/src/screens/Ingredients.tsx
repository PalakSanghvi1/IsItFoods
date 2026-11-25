import type { KnowledgeBase } from '@isitfoods/engine';
import { Pill } from '../components/pieces.tsx';
import { dayMonthYear } from '../model/format.ts';
import { productTitle } from '../model/queue.ts';
import { productsWith, type UnknownIngredient } from '../model/unrecognized.ts';

export function Ingredients({ unknown, kb }: { unknown: UnknownIngredient[]; kb: KnowledgeBase }) {
  return (
    <>
      <div className="page-head">
        <h1>Ingredients</h1>
        <p className="muted">
          Words our ingredient database doesn’t have, on the label photos shoppers sent and the
          products they sent suggestions about. A product with one shows Incomplete.
        </p>
      </div>
      {unknown.length === 0 && (
        <p className="empty">Every ingredient on those lists is in the database.</p>
      )}
      {unknown.map((item) => (
        <section key={item.key} className="card">
          <UnknownDetail unknown={item} />
        </section>
      ))}
      {unknown.length > 0 && (
        <p className="small muted">
          The database is the JSON in packages/engine/data, with {kb.ingredients.length} entries.
          Add an entry or a spelling there in a pull request, then run npm run kb:publish, and it
          goes from this list.
        </p>
      )}
    </>
  );
}

/** A word we don't have, and the lists it's on. */
export function UnknownDetail({ unknown }: { unknown: UnknownIngredient }) {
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
        <Pill tone="new">New ingredient</Pill>
      </div>
      <ul className="stack">
        {foundIn.slice(0, 5).map((found) => (
          <li key={`${found.barcode}/${found.date}/${found.from}`} className="tile">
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
        There’s nothing to decide here. Check the photo or the package first: it can be a misread.
        Once the published ingredient database has the word, reloading the page takes it off this
        list.
      </p>
    </>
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
