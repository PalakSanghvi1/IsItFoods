import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { Verdict } from '@isitfoods/engine';
import { loadPhoto, type Bucket } from '../api/client.ts';
import type { Lookup } from '../api/types.ts';
import { diffWords } from '../model/diff.ts';
import { listOrigin, shownLink } from '../model/format.ts';
import type { Tone } from '../model/queue.ts';

export function Pill({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`pill pill-${tone}`}>{children}</span>;
}

const VERDICTS: Record<Verdict, string> = {
  yes: 'Yes',
  cant_confirm: 'Can’t confirm',
  incomplete: 'Incomplete',
  no: 'No',
};

export function VerdictPill({ verdict }: { verdict: Verdict }) {
  return <span className={`pill pill-${verdict}`}>{VERDICTS[verdict]}</span>;
}

/** One line of the pre-check, with the mockup's icons. */
export function CheckLine({ ok, children }: { ok: boolean; children: ReactNode }) {
  const stroke = { strokeWidth: 2.5, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
  return (
    <div className="check">
      <svg
        role="img"
        aria-label={ok ? 'Passed' : 'Needs attention'}
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke={ok ? 'var(--yes)' : 'var(--warn)'}
        {...stroke}
      >
        {ok ? (
          <>
            <circle cx="12" cy="12" r="9" />
            <polyline points="8 12.5 11 15.5 16 9.5" />
          </>
        ) : (
          <>
            <path d="M12 3l9.5 17h-19z" />
            <line x1="12" y1="10" x2="12" y2="14" />
            <line x1="12" y1="17" x2="12.01" y2="17" />
          </>
        )}
      </svg>
      <span className="wrap">{children}</span>
    </div>
  );
}

/** A rule's facts, as the mockup lists them. */
export function Facts({ rows }: { rows: readonly { label: string; value: ReactNode }[] }) {
  return (
    <dl className="facts">
      {rows.map(({ label, value }) => (
        <FactRow key={label} label={label} value={value} />
      ))}
    </dl>
  );
}

function FactRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </>
  );
}

/** A private photo, loaded with the owner's session. Opens full size. */
export function Photo({
  bucket,
  path,
  alt,
  onShown,
}: {
  bucket: Bucket;
  path: string;
  alt: string;
  /** It's there, and a picture. */
  onShown?: () => void;
}) {
  const [loaded, setLoaded] = useState<{ path: string; src?: string; error?: string } | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    let src: string | undefined;
    let gone = false;
    loadPhoto(bucket, path).then(
      (blob) => {
        if (gone) return;
        src = URL.createObjectURL(blob);
        setLoaded({ path, src });
      },
      (error: unknown) => {
        if (!gone) setLoaded({ path, error: messageOf(error) });
      },
    );
    return () => {
      gone = true;
      if (src !== undefined) URL.revokeObjectURL(src);
    };
  }, [bucket, path]);

  const current = loaded?.path === path ? loaded : null;
  if (current?.src === undefined) {
    return (
      <button type="button" className="photo" disabled>
        {current?.error ?? 'Loading the photo…'}
      </button>
    );
  }
  return (
    <>
      <button
        type="button"
        className="photo"
        aria-label={`${alt}. Open full size`}
        onClick={() => dialog.current?.showModal()}
      >
        <img
          src={current.src}
          alt=""
          onLoad={onShown}
          onError={() => setLoaded({ path, error: 'That file isn’t a photo.' })}
        />
      </button>
      <dialog ref={dialog} className="photo-full" aria-label={alt}>
        <form method="dialog">
          <button type="submit" className="button button-small">
            Close
          </button>
        </form>
        <img src={current.src} alt={alt} />
      </dialog>
    </>
  );
}

/** A shopper's link: where it really goes, opened apart from this page. */
export function ShopperLink({ link }: { link: string }) {
  const shown = shownLink(link);
  if (!shown) return <span className="wrap">{link}</span>;
  return (
    <span className="wrap">
      <a href={shown.href} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
        Open on {shown.host}
      </a>
      <br />
      <span className="small muted">{shown.href}</span>
    </span>
  );
}

/** A product's current list, with where it's from and the credit its license asks for. */
export function CurrentList({ lookup, children }: { lookup: Lookup; children?: ReactNode }) {
  const { ingredients, attribution } = lookup;
  return (
    <div className="stack">
      {ingredients ? (
        <>
          <span className="label">{listOrigin(ingredients.source, ingredients.source_date)}</span>
          <p className="list-text">{children ?? ingredients.text}</p>
        </>
      ) : (
        <p className="muted">We don’t have this product’s ingredient list.</p>
      )}
      {attribution && (
        <p className="small muted">
          {attribution.text}{' '}
          <a href={attribution.url} target="_blank" rel="noopener noreferrer">
            Product page
          </a>{' '}
          ·{' '}
          <a href={attribution.license_url} target="_blank" rel="noopener noreferrer">
            License
          </a>
        </p>
      )}
    </div>
  );
}

/** One of two lists, with the words the other doesn't have. */
export function Diff({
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

/** A note and a button that does something with it, like rejecting. */
export function NoteForm({
  label,
  hint,
  action,
  danger,
  run,
  cancel,
}: {
  label: string;
  hint?: string;
  action: string;
  danger?: boolean;
  run: (note: string) => Promise<void>;
  cancel: () => void;
}) {
  const [note, setNote] = useState('');
  const { busy, error, go } = useAction();
  const hintId = useId();
  return (
    <form
      className="panel"
      onSubmit={(event) => {
        event.preventDefault();
        void go(() => run(note.trim()));
      }}
    >
      <label className="field">
        <span>{label}</span>
        <textarea
          className="input"
          value={note}
          maxLength={2000}
          disabled={busy}
          aria-describedby={hint === undefined ? undefined : hintId}
          onChange={(event) => setNote(event.target.value)}
        />
      </label>
      {hint !== undefined && (
        <p id={hintId} className="small muted">
          {hint}
        </p>
      )}
      <Problem text={error} />
      <div className="row">
        <button
          type="submit"
          className={`button ${danger ? 'button-danger' : 'button-primary'}`}
          disabled={busy || note.trim() === ''}
        >
          {busy ? 'Working…' : action}
        </button>
        <button type="button" className="button" disabled={busy} onClick={cancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function Problem({ text }: { text: string | null }) {
  if (text === null) return null;
  return (
    <p role="alert" className="banner banner-no">
      {text}
    </p>
  );
}

/** Runs something once at a time, and keeps what went wrong. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, go };
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'That didn’t work. Try again in a moment.';
}
