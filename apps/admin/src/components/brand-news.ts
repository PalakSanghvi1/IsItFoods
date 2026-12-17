import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { KnowledgeBaseRelease } from '@isitfoods/engine';
import { ApiError, brandRuleNews, MOST_LOOKED_AT, noteNotAtSpot } from '../api/client.ts';
import type { BrandRuleRow, LookedAt, RuleRow } from '../api/types.ts';
import { judgedWith, newsKey, readNews, type BrandNews } from '../model/brand-news.ts';
import { judgeContext, storedRule } from '../model/brand-rule.ts';
import { todayUtc } from '../model/format.ts';
import { NotWanted } from '../model/in-turns.ts';
import { turns } from './brand-pieces.tsx';
import { messageOf } from './pieces.tsx';

/** A brand rule's news, as far as the page has it. */
export interface NewsState {
  /** Null until it's been read once. */
  news: BrandNews | null;
  /** Something it rests on changed since, so it's being read again. */
  stale: boolean;
  /** Why it couldn't be read, or null. */
  failed: string | null;
}

export interface AllNews {
  of: (brandRuleId: string) => NewsState;
  /** Reads it again, as after an answer that says it isn't how things are. */
  again: (brandRuleId: string) => void;
  /**
   * Reads every brand rule's again: an import, or a label photo, can have changed products that
   * nothing on this page knows of.
   */
  allAgain: () => void;
}

const NOT_READ: NewsState = { news: null, stale: true, failed: null };

/**
 * What every brand rule in use has for the owner to look at, read one brand rule at a time in the
 * background, and again when something one rests on changes. Products without the ingredient at the
 * spot are recorded, so the next time they aren't read again.
 */
export function useBrandNews(
  brandRules: readonly BrandRuleRow[] | null,
  rules: readonly RuleRow[],
  release: KnowledgeBaseRelease,
): AllNews {
  const [known, setKnown] = useState<
    ReadonlyMap<string, { key: string; news: BrandNews | null; failed: string | null }>
  >(new Map());
  const [asked, setAsked] = useState<ReadonlyMap<string, number>>(new Map());
  const [round, setRound] = useState(0);
  const active = useMemo(
    () => (brandRules ?? []).filter((b) => b.status === 'active'),
    [brandRules],
  );
  const judged = useMemo(
    () => judgedWith(release.knowledgeBase, import.meta.env.ENGINE_SOURCES),
    [release],
  );
  const keys = useMemo(
    () =>
      new Map(
        active.map((b) => [b.id, `${newsKey(b, rules, judged)}/${asked.get(b.id) ?? 0}/${round}`]),
      ),
    [active, rules, judged, asked, round],
  );
  // What's been read, or couldn't be, so each is read once.
  const read = useRef(new Map<string, string>());

  useEffect(() => {
    let gone = false;
    const stopped = () => gone;
    const readAll = async () => {
      const today = todayUtc(new Date());
      for (const brand of active) {
        const key = keys.get(brand.id)!;
        if (read.current.get(brand.id) === key) continue;
        let notAtSpot: LookedAt[] = [];
        try {
          const answer = await readNews(
            storedRule(brand),
            judgeContext(rules, brand.id, release, today),
            (after) => brandRuleNews(brand.id, judged, after),
            turns(stopped),
          );
          if (gone) return;
          notAtSpot = answer.notAtSpot;
          read.current.set(brand.id, key);
          setKnown((k) => new Map([...k, [brand.id, { key, news: answer.news, failed: null }]]));
        } catch (e) {
          if (gone || e instanceof NotWanted) return;
          read.current.set(brand.id, key);
          const failed =
            e instanceof ApiError && e.missing
              ? 'The database needs npm run db:push first.'
              : messageOf(e);
          // What was read before stays, to look at.
          setKnown((k) => {
            return new Map([
              ...k,
              [brand.id, { key, news: k.get(brand.id)?.news ?? null, failed }],
            ]);
          });
        }
        try {
          for (let i = 0; i < notAtSpot.length; i += MOST_LOOKED_AT) {
            await noteNotAtSpot(brand.id, judged, notAtSpot.slice(i, i + MOST_LOOKED_AT));
          }
        } catch (e) {
          // It only saves reading them again the next time.
          console.warn('Products without the ingredient weren’t recorded:', messageOf(e));
        }
        if (gone) return;
      }
    };
    void readAll();
    return () => {
      gone = true;
    };
  }, [active, keys, rules, release, judged]);

  const again = useCallback((brandRuleId: string) => {
    setAsked((a) => new Map([...a, [brandRuleId, (a.get(brandRuleId) ?? 0) + 1]]));
  }, []);
  const allAgain = useCallback(() => setRound((r) => r + 1), []);
  return useMemo(
    () => ({
      of: (id) => {
        const have = known.get(id);
        if (have === undefined) return NOT_READ;
        const { key, news, failed } = have;
        const stale = key !== keys.get(id);
        return { news, stale, failed: stale ? null : failed };
      },
      again,
      allAgain,
    }),
    [known, keys, again, allAgain],
  );
}
