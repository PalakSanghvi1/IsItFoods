import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

import { api } from '../api/client';
import { lookUpBarcode, type ProductLookup } from './lookup';
import { addScan, updateScan, type RecentScan } from './recent';
import { saveRecentScans } from './storage';

interface ScansContextValue {
  recent: RecentScan[];
  /** Lookups since the app started, by 14-digit barcode, including products we don't have. */
  lookups: Record<string, ProductLookup>;
  /**
   * Looks up what the scanner read, or what the shopper typed, and adds a product we have to the
   * recent scans. Null when it isn't a valid product barcode. Throws an `ApiError` when the
   * lookup fails.
   */
  lookUp: (scanned: string) => Promise<ProductLookup | null>;
  /**
   * Looks a saved product up again, once per app start, so a recent scan shows the newest
   * ingredient list. Offline, the saved copy stays.
   */
  refresh: (barcode: string) => void;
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
  const saved = useRef(initial);
  const queue = useRef(Promise.resolve());
  const refreshed = useRef(new Set<string>());

  useEffect(() => {
    if (recent === saved.current) return;
    saved.current = recent;
    queue.current = queue.current
      .then(() => saveRecentScans(recent))
      .catch((error: unknown) => console.warn('Could not save the recent scans', error));
  }, [recent]);

  async function lookUp(scanned: string): Promise<ProductLookup | null> {
    const lookup = await lookUpBarcode(api, scanned);
    if (!lookup) return null;
    refreshed.current.add(lookup.barcode);
    setLookups((l) => ({ ...l, [lookup.barcode]: lookup }));
    if (lookup.found && lookup.product) {
      setRecent((r) => addScan(r, { scannedAt: new Date().toISOString(), lookup }));
    }
    return lookup;
  }

  function refresh(barcode: string) {
    if (refreshed.current.has(barcode)) return;
    refreshed.current.add(barcode);
    lookUpBarcode(api, barcode)
      .then((lookup) => {
        if (!lookup) return;
        setLookups((l) => ({ ...l, [lookup.barcode]: lookup }));
        if (lookup.found && lookup.product) setRecent((r) => updateScan(r, lookup));
      })
      .catch(() => {
        // Offline or a server error: the saved copy is still shown, with its date.
      });
  }

  return <ScansContext value={{ recent, lookups, lookUp, refresh }}>{children}</ScansContext>;
}

export function useScans(): ScansContextValue {
  const value = useContext(ScansContext);
  if (!value) throw new Error('useScans needs a ScansProvider');
  return value;
}
