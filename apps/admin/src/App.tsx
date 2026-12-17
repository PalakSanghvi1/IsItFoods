import type { Session } from '@supabase/supabase-js';
import type { KnowledgeBaseRelease } from '@isitfoods/engine';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiError,
  isAdmin,
  loadBrandRules,
  loadLabelChanges,
  loadLists,
  loadQueue,
  loadRelease,
  loadReviewedWords,
  loadRules,
  onSession,
  signOut,
} from './api/client.ts';
import type {
  BrandRuleRow,
  LabelChanges,
  ListRow,
  QueueItem,
  ReviewedWord,
  RuleRow,
} from './api/types.ts';
import { useBrandNews, type AllNews } from './components/brand-news.ts';
import { messageOf, Problem } from './components/pieces.tsx';
import { APP_NAME } from './name.ts';
import { isWaiting } from './model/brand-news.ts';
import { labelChangesCount } from './model/label-changes.ts';
import { publication, publicationNote } from './model/publication.ts';
import { isOpen } from './model/queue.ts';
import { unknownIngredients, type UnknownIngredient } from './model/unrecognized.ts';
import { Ingredients } from './screens/Ingredients.tsx';
import { LabelChangesScreen } from './screens/LabelChanges.tsx';
import { Queue } from './screens/Queue.tsx';
import { Rules } from './screens/Rules.tsx';
import { NotTheOwner, SignIn } from './screens/SignIn.tsx';

/** Everything the page shows, read together so it fits together. */
export interface AdminData {
  release: KnowledgeBaseRelease;
  queue: QueueItem[];
  rules: RuleRow[];
  /** Null when the database doesn't have them yet. */
  brandRules: BrandRuleRow[] | null;
  changes: LabelChanges;
  lists: ListRow[];
  /** Null when the database doesn't have reviews yet. */
  reviewed: ReviewedWord[] | null;
}

export function App() {
  // Undefined until the saved session has been read.
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  useEffect(() => onSession(setSession), []);
  if (session === undefined) return null;
  if (session === null) return <SignIn notice={null} />;
  return <SignedIn key={session.user.id} email={session.user.email ?? 'This account'} />;
}

function SignedIn({ email }: { email: string }) {
  const [admin, setAdmin] = useState<boolean | null>(null);
  const [data, setData] = useState<AdminData | null>(null);
  const [error, setError] = useState<string | null>(null);

  // An answer that arrives after a newer one was asked for would show what's already changed.
  const asked = useRef(0);
  const load = useCallback(async () => {
    const mine = ++asked.current;
    setError(null);
    try {
      const owner = await isAdmin();
      setAdmin(owner);
      if (!owner) return;
      const [release, queue, rules, brandRules, changes, lists, reviewed] = await Promise.all([
        loadRelease(),
        loadQueue(),
        loadRules(),
        loadBrandRules(),
        loadLabelChanges(),
        loadLists(),
        loadReviewedWords(),
      ]);
      if (mine === asked.current)
        setData({ release, queue, rules, brandRules, changes, lists, reviewed });
    } catch (e) {
      if (e instanceof ApiError && e.signedOut) await signOut();
      setError(messageOf(e));
    }
  }, []);
  useEffect(() => {
    // Reading what's there when the page opens.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  if (admin === false) return <NotTheOwner email={email} />;
  if (!data) {
    return (
      <main className="card sign-in">
        <h1>{APP_NAME} Admin</h1>
        {error === null ? <p className="muted">Loading…</p> : <Problem text={error} />}
        {error !== null && (
          <div className="row">
            <button type="button" className="button" onClick={() => void load()}>
              Try again
            </button>
            <button type="button" className="button" onClick={() => void signOut()}>
              Sign out
            </button>
          </div>
        )}
      </main>
    );
  }
  return <Frame email={email} data={data} error={error} reload={load} />;
}

const SECTIONS = [
  { id: 'queue', label: 'Review queue' },
  { id: 'rules', label: 'Brand & product rules' },
  { id: 'ingredients', label: 'Ingredients' },
  { id: 'changes', label: 'Label changes' },
] as const;

function Frame({
  email,
  data,
  error,
  reload,
}: {
  email: string;
  data: AdminData;
  error: string | null;
  reload: () => Promise<void>;
}) {
  const { section, item } = useAddress();
  const unknown = useMemo(
    () => unknownIngredients(data.lists, data.release.knowledgeBase, data.reviewed ?? []),
    [data.lists, data.release, data.reviewed],
  );
  const note = publicationNote(publication(data.rules, data.release.rules));
  const news = useBrandNews(data.brandRules, data.rules, data.release);
  const brandsWaiting = (data.brandRules ?? []).filter(
    (b) => b.status === 'active' && isWaiting(news.of(b.id).news),
  ).length;
  const counts: Record<string, number> = {
    queue: data.queue.filter((s) => isOpen(s.status)).length + brandsWaiting,
    ingredients: unknown.filter((u) => u.review === null).length,
    changes: labelChangesCount(data.changes, data.rules),
  };

  return (
    <div className="frame">
      <nav className="nav" aria-label="Admin sections">
        <div className="nav-title">{APP_NAME} Admin</div>
        {SECTIONS.map(({ id, label }) => (
          <a key={id} href={`#${id}`} aria-current={section === id ? 'page' : undefined}>
            {label} {counts[id] ? <span className="nav-count">{counts[id]}</span> : null}
          </a>
        ))}
        <div className="nav-foot">
          <EmailLine email={email} />
          <button type="button" className="link-button" onClick={() => void signOut()}>
            Sign out
          </button>
        </div>
      </nav>
      <main className="main">
        {/* The rules page has the button itself. */}
        {note !== null && section !== 'rules' && (
          <p className="banner">
            {note} <a href="#rules">Publish them</a>
          </p>
        )}
        <Problem text={error} />
        <Section
          section={section}
          item={item}
          data={data}
          news={news}
          unknown={unknown}
          reload={reload}
        />
      </main>
    </div>
  );
}

/** An address too long for its line breaks before the @ first. */
function EmailLine({ email }: { email: string }) {
  const at = email.lastIndexOf('@');
  if (at < 1) return <span>{email}</span>;
  return (
    <span>
      {email.slice(0, at)}
      <wbr />
      {email.slice(at)}
    </span>
  );
}

function Section({
  section,
  item,
  data,
  news,
  unknown,
  reload,
}: {
  section: string;
  item: string | null;
  data: AdminData;
  news: AllNews;
  unknown: UnknownIngredient[];
  reload: () => Promise<void>;
}) {
  switch (section) {
    case 'rules':
      return <Rules data={data} news={news} selected={item} reload={reload} />;
    case 'ingredients':
      return <Ingredients unknown={unknown} data={data} reload={reload} />;
    case 'changes':
      return (
        <LabelChangesScreen
          data={data}
          reload={async () => {
            await reload();
            // A label published there can be a new product's.
            news.allAgain();
          }}
        />
      );
    default:
      return <Queue data={data} news={news} unknown={unknown} selected={item} reload={reload} />;
  }
}

function decoded(text: string): string | null {
  try {
    return decodeURIComponent(text);
  } catch {
    return null;
  }
}

/**
 * Where the page is, from its address: #queue, #queue/<suggestion>, #queue/brand-<brand rule> or
 * #rules/<brand rule>.
 */
function useAddress(): { section: string; item: string | null } {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const changed = () => setHash(window.location.hash);
    window.addEventListener('hashchange', changed);
    return () => window.removeEventListener('hashchange', changed);
  }, []);
  const [section = '', item = ''] = hash.replace(/^#/, '').split('/');
  return { section: section || 'queue', item: item === '' ? null : decoded(item) };
}
