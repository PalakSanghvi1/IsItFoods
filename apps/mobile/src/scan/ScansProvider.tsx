import { normalizeBarcode } from '@isitfoods/engine';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

import { api } from '../api/client';
import { SaveQueue } from '../privacy/start-over';
import { lookUpBarcode, type ProductLookup } from './lookup';
import { addScan, savedLookup, updateScan, type RecentScan } from './recent';
import { removeRecentScans, saveRecentScans } from './storage';

/**
 * How the newest lookup of a barcode is going, when it hasn't simply worked: under way, failed
 * (with the error, to say why), or refused because the code isn't a product barcode.
 */
export type LookupStatus =
  { kind: 'checking' } | { kind: 'failed'; error: unknown } | { kind: 'invalid' };

interface ScansContextValue {
  recent: RecentScan[];
  /** Lookups since the app started, by 14-digit barcode, including products we don't have. */
  lookups: Record<string, ProductLookup>;
  /** By 14-digit barcode, the lookups that are under way or didn't work. */
  statuses: Record<string, LookupStatus>;
  /**
   * Looks up what the scanner read, or what the shopper typed, and adds a product we have to the
   * recent scans. Null when it isn't a valid product barcode. Throws an `ApiError` when the
   * lookup fails.
   */
  lookUp: (scanned: string) => Promise<ProductLookup | null>;
  /**
   * Looks a saved product up again, once per app start, so a recent scan shows the newest
   * ingredient list. Offline, the saved copy stays, and its status says the lookup failed.
   * `force` looks it up again even if it already was, for "Try again".
   */
  refresh: (barcode: string, options?: { force?: boolean }) => void;
  /** The copy of a product the phone already has, for opening it without a connection. */
  saved: (scanned: string) => ProductLookup | undefined;
  /**
   * Forgets the recent scans and this app start's lookups, as on a fresh install: in memory at
   * once, then on the phone after any save already on its way. A lookup still on its way keeps
   * nothing. For "Delete my data" (`useStartOver`).
   */
  startOver: () => Promise<void>;
}

const ScansContext = createContext<ScansContextValue | null>(null);

/** Shares the recent scans and lookups with every screen, and saves the recent scans. */
export function ScansProvider({
  initial,
  children,
}: {
  initial: RecentScan[];
  children: ReactNode;
}) {
  const [recent, setRecent] = useState(initial);
  const [lookups, setLookups] = useState<Record<string, ProductLookup>>({});
  const [statuses, setStatuses] = useState<Record<string, LookupStatus>>({});
  const saved = useRef(initial);
  // One write at a time, in order. Its round says whether the app has started over since a lookup
  // began.
  const [queue] = useState(() => new SaveQueue());
  const refreshed = useRef(new Set<string>());
  // Barcodes being looked up right now, so a second request waits for the first's answer.
  const inFlight = useRef(new Set<string>());

  useEffect(() => {
    if (recent === saved.current) return;
    saved.current = recent;
    queue.save(() => saveRecentScans(recent), {
      failed: (error) => console.warn('Could not save the recent scans', error),
    });
  }, [recent, queue]);

  function setStatus(barcode: string, status: LookupStatus | null) {
    setStatuses((s) => {
      if (status === null) {
        if (!(barcode in s)) return s;
        const rest = { ...s };
        delete rest[barcode];
        return rest;
      }
      return { ...s, [barcode]: status };
    });
  }

  function keep(lookup: ProductLookup) {
    setLookups((l) => ({ ...l, [lookup.barcode]: lookup }));
    setStatus(lookup.barcode, null);
  }

  async function lookUp(scanned: string): Promise<ProductLookup | null> {
    const barcode = normalizeBarcode(scanned);
    const round = queue.round;
    try {
      const lookup = await lookUpBarcode(api, scanned);
      if (!lookup) return null;
      // The app started over meanwhile: the answer goes back, but nothing here keeps it.
      if (queue.round !== round) return lookup;
      refreshed.current.add(lookup.barcode);
      keep(lookup);
      if (lookup.found && lookup.product) {
        setRecent((r) => addScan(r, { scannedAt: new Date().toISOString(), lookup }));
      }
      return lookup;
    } catch (error) {
      // A result opened from the saved copy says why it couldn't be looked up, and doesn't try
      // again by itself straight away.
      if (barcode && queue.round === round) {
        refreshed.current.add(barcode);
        setStatus(barcode, { kind: 'failed', error });
      }
      throw error;
    }
  }

  function refresh(scanned: string, options: { force?: boolean } = {}) {
    const barcode = normalizeBarcode(scanned);
    if (!barcode) {
      // Once only: the result screen asks again on every render.
      if (refreshed.current.has(scanned)) return;
      refreshed.current.add(scanned);
      setStatus(scanned, { kind: 'invalid' });
      return;
    }
    if (inFlight.current.has(barcode)) return;
    if (refreshed.current.has(barcode) && !options.force) return;
    refreshed.current.add(barcode);
    // This round's, so one from before a start over can't clear a newer lookup's place.
    const flights = inFlight.current;
    flights.add(barcode);
    const round = queue.round;
    setStatus(barcode, { kind: 'checking' });
    lookUpBarcode(api, barcode)
      .then((lookup) => {
        if (!lookup || queue.round !== round) return;
        keep(lookup);
        if (lookup.found && lookup.product) setRecent((r) => updateScan(r, lookup));
      })
      .catch((error: unknown) => {
        // Offline or a server error: the saved copy is still shown, with its date.
        if (queue.round === round) setStatus(barcode, { kind: 'failed', error });
      })
      .finally(() => flights.delete(barcode));
  }

  function startOver(): Promise<void> {
    const none: RecentScan[] = [];
    // Already "saved", so the effect doesn't write the empty list: clearing removes it instead.
    saved.current = none;
    setRecent(none);
    setLookups({});
    setStatuses({});
    refreshed.current = new Set();
    inFlight.current = new Set();
    return queue.clear(removeRecentScans);
  }

  return (
    <ScansContext
      value={{
        recent,
        lookups,
        statuses,
        lookUp,
        refresh,
        saved: (scanned) => savedLookup(lookups, recent, scanned),
        startOver,
      }}
    >
      {children}
    </ScansContext>
  );
}

export function useScans(): ScansContextValue {
  const value = useContext(ScansContext);
  if (!value) throw new Error('useScans needs a ScansProvider');
  return value;
}
