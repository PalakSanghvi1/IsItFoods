import { useState } from 'react';
import type { KnowledgeBase } from '@isitfoods/engine';
import type { AdminData } from '../App.tsx';
import type { AllNews } from '../components/brand-news.ts';
import { spotName } from '../components/brand-pieces.tsx';
import { Notice, useNotice } from '../components/notice.tsx';
import { Pill, useAction } from '../components/pieces.tsx';
import { isWaiting, newsLines } from '../model/brand-news.ts';
import { storedRule } from '../model/brand-rule.ts';
import { joinAnd, shortAge } from '../model/format.ts';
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
import { BrandNewsDetail } from './BrandNews.tsx';
import { UnknownDetail, WordPill } from './Ingredients.tsx';
import { SuggestionDetail } from './Suggestion.tsx';

export function Queue({
  data,
  news,
  unknown,
  selected,
  reload,
}: {
  data: AdminData;
  /** What each brand rule has waiting. */
  news: AllNews;
  unknown: UnknownIngredient[];
  /** The card that's open, from the address. */
  selected: string | null;
  reload: () => Promise<void>;
}) {
  const [filter, setFilter] = useState<Filter>('all');
  const [decided, setDecided] = useState(false);
  const kb = data.release.knowledgeBase;
  const { notice, say, attempt, clear } = useNotice(reload);
  const refreshing = useAction();
  // The brand rule whose new products are being approved: its card stays until that's done.
  const [running, setRunning] = useState<string | null>(null);
  const inUse = (data.brandRules ?? []).filter((b) => b.status === 'active');
  const brands = inUse.flatMap((brand) => {
    const { news: waiting } = news.of(brand.id);
    return isWaiting(waiting) || (waiting !== null && running === brand.id)
      ? [{ brand, news: waiting }]
      : [];
  });
  // Nothing waiting isn't said of a brand rule until it's been looked at.
  const failed = inUse.filter((b) => news.of(b.id).failed !== null);
  const looking = inUse.some((b) => news.of(b.id).news === null && news.of(b.id).failed === null);
  const cards = cardsFor(filter, decided, data.queue, unknown, brands);
  const everything = [
    ...cardsFor('all', false, data.queue, unknown, brands),
    ...cardsFor('all', true, data.queue, unknown),
  ];
  // A link to a card opens it, whatever is filtered. Otherwise the one that's open stays, since the
  // brand rules' cards come in after the others, and then the first one shown.
  const [last, setLast] = useState<string | null>(null);
  const open =
    everything.find((c) => c.key === selected) ??
    cards.find((c) => c.key === last) ??
    cards[0] ??
    null;
  if (open !== null && open.key !== last) setLast(open.key);

  return (
    <>
      <div className="page-head">
        <h1>Review queue</h1>
        <p className="muted">
          Shopper suggestions, pre-checked by AI, and new and changed products of your brand rules.
          Nothing changes a verdict until you approve it.
        </p>
      </div>
      <Notice notice={notice} />
      {failed.length > 0 && (
        <div className="banner between">
          <span>
            {joinAnd(failed.map((b) => b.name))} couldn’t be looked at for new products.{' '}
            {news.of(failed[0]!.id).failed}
          </span>
          <button
            type="button"
            className="button button-small"
            onClick={() => failed.forEach((b) => news.again(b.id))}
          >
            Try again
          </button>
        </div>
      )}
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
                setLast(null);
                clear();
                window.location.hash = 'queue';
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="row">
          <button
            type="button"
            className="filter"
            disabled={refreshing.busy || running !== null}
            onClick={() =>
              void refreshing.go(async () => {
                await reload();
                news.allAgain();
              })
            }
          >
            {refreshing.busy ? 'Refreshing…' : 'Refresh'}
          </button>
          <button
            type="button"
            className="filter"
            aria-pressed={decided}
            onClick={() => {
              setDecided(!decided);
              setLast(null);
              clear();
              window.location.hash = 'queue';
            }}
          >
            Decided
          </button>
        </div>
      </div>
      <div className="split">
        <div className="split-list">
          {cards.length === 0 && (
            <p className="empty">
              {decided
                ? 'Nothing decided yet.'
                : looking && (filter === 'all' || filter === 'brands')
                  ? 'Looking for your brand rules’ new products…'
                  : 'Nothing here is waiting for you.'}
            </p>
          )}
          {cards.map((card) => (
            <QueueCard
              key={card.key}
              card={card}
              kb={kb}
              open={card.key === open?.key}
              select={() => {
                clear();
                window.location.hash = `queue/${encodeURIComponent(card.key)}`;
              }}
            />
          ))}
        </div>
        {open?.kind === 'suggestion' && (
          <SuggestionDetail key={open.key} id={open.item.id} data={data} reload={reload} />
        )}
        {open?.kind === 'brand' && (
          <BrandNewsDetail
            key={open.key}
            brand={open.brand}
            data={data}
            state={news.of(open.brand.id)}
            again={() => news.again(open.brand.id)}
            attempt={(work) => attempt(work, () => news.again(open.brand.id))}
            say={say}
            reload={reload}
            running={running === open.brand.id}
            setRunning={setRunning}
          />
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
  if (card.kind === 'brand') {
    const { brand } = card;
    return (
      <button type="button" className="queue-card" aria-pressed={open} onClick={select}>
        <span className="queue-card-title">
          {brand.name}: {spotName(brand.ingredient_id, brand.within_ingredient_id, kb)}
        </span>
        {newsLines(card.news, storedRule(brand).rule).map((line) => (
          <span key={line} className="queue-card-product">
            {line}
          </span>
        ))}
        <span className="row">
          <Pill tone="new">Brand rule</Pill>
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
