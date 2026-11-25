import { useState } from 'react';
import type { KnowledgeBase } from '@isitfoods/engine';
import type { AdminData } from '../App.tsx';
import { Pill } from '../components/pieces.tsx';
import { shortAge } from '../model/format.ts';
import {
  cardsFor,
  directionPill,
  FILTERS,
  productTitle,
  STATUS_LABELS,
  suggestionTitle,
  type Card,
  type Filter,
} from '../model/queue.ts';
import { productsWith, type UnknownIngredient } from '../model/unrecognized.ts';
import { UnknownDetail, WordPill } from './Ingredients.tsx';
import { SuggestionDetail } from './Suggestion.tsx';

export function Queue({
  data,
  unknown,
  selected,
  reload,
}: {
  data: AdminData;
  unknown: UnknownIngredient[];
  /** The card that's open, from the address. */
  selected: string | null;
  reload: () => Promise<void>;
}) {
  const [filter, setFilter] = useState<Filter>('all');
  const [decided, setDecided] = useState(false);
  const kb = data.release.knowledgeBase;
  const cards = cardsFor(filter, decided, data.queue, unknown);
  const everything = [
    ...cardsFor('all', false, data.queue, unknown),
    ...cardsFor('all', true, data.queue, unknown),
  ];
  // A link to a card opens it, whatever is filtered. Otherwise the first one shown.
  const open = everything.find((c) => c.key === selected) ?? cards[0] ?? null;

  return (
    <>
      <div className="page-head">
        <h1>Review queue</h1>
        <p className="muted">
          Shopper suggestions, pre-checked by AI. Nothing changes a verdict until you approve it.
        </p>
      </div>
      <div className="between">
        <div className="row" role="group" aria-label="Filter">
          {FILTERS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              className="filter"
              aria-pressed={filter === id}
              onClick={() => {
                setFilter(id);
                setDecided(false);
                window.location.hash = 'queue';
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="filter"
          aria-pressed={decided}
          onClick={() => {
            setDecided(!decided);
            window.location.hash = 'queue';
          }}
        >
          Decided
        </button>
      </div>
      <div className="split">
        <div className="split-list">
          {cards.length === 0 && (
            <p className="empty">
              {decided ? 'Nothing decided yet.' : 'Nothing here is waiting for you.'}
            </p>
          )}
          {cards.map((card) => (
            <QueueCard
              key={card.key}
              card={card}
              kb={kb}
              open={card.key === open?.key}
              select={() => {
                window.location.hash = `queue/${encodeURIComponent(card.key)}`;
              }}
            />
          ))}
        </div>
        {open?.kind === 'suggestion' && (
          <SuggestionDetail key={open.key} id={open.item.id} data={data} reload={reload} />
        )}
        {open?.kind === 'new' && (
          <section className="card split-detail">
            <UnknownDetail unknown={open.item} data={data} reload={reload} />
          </section>
        )}
      </div>
    </>
  );
}

function QueueCard({
  card,
  kb,
  open,
  select,
}: {
  card: Card;
  kb: KnowledgeBase;
  open: boolean;
  select: () => void;
}) {
  const now = new Date();
  if (card.kind === 'new') {
    const { name, foundIn } = card.item;
    const products = productsWith(card.item);
    return (
      <button type="button" className="queue-card" aria-pressed={open} onClick={select}>
        <span className="between">
          <span className="queue-card-title">“{name}”</span>
          <span className="small muted">{shortAge(`${foundIn[0]!.date}T00:00:00Z`, now)}</span>
        </span>
        <span className="queue-card-product">
          {products === 1
            ? productTitle(foundIn[0]!.product, foundIn[0]!.barcode)
            : `${products} products`}
        </span>
        <span className="row">
          <WordPill unknown={card.item} />
        </span>
      </button>
    );
  }
  const { item } = card;
  const { label, tone } = directionPill(item.direction);
  return (
    <button type="button" className="queue-card" aria-pressed={open} onClick={select}>
      <span className="between">
        <span className="queue-card-title">{suggestionTitle(item, kb)}</span>
        <span className="small muted">{shortAge(item.created_at, now)}</span>
      </span>
      <span className="queue-card-product">{productTitle(item.product, item.barcode)}</span>
      <span className="row">
        <Pill tone={tone}>{label}</Pill>
        {item.status !== 'pending' && <Pill>{STATUS_LABELS[item.status]}</Pill>}
      </span>
    </button>
  );
}
