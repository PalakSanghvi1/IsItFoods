/**
 * The recent scans list on the scan screen. Each entry keeps the facts the lookup returned, not
 * verdicts: verdicts are worked out again with the shopper's current diets whenever the list is
 * shown. Plain TypeScript with no React Native imports, so the tests run it in Node.
 */
import { normalizeBarcode } from '@isitfoods/engine';

import { readLookup, type ProductLookup } from './lookup';

export interface RecentScan {
  /** When it was scanned, as an ISO date and time. */
  scannedAt: string;
  lookup: ProductLookup;
}

/** How many scans the list keeps. */
export const RECENT_SCANS_KEPT = 20;

/** Adds a scan to the top of the list. Scanning a product again moves it to the top. */
export function addScan(list: RecentScan[], scan: RecentScan): RecentScan[] {
  return [scan, ...list.filter((s) => s.lookup.barcode !== scan.lookup.barcode)].slice(
    0,
    RECENT_SCANS_KEPT,
  );
}

/** Replaces a product's saved lookup with a newer one, keeping its place and scan time. */
export function updateScan(list: RecentScan[], lookup: ProductLookup): RecentScan[] {
  return list.map((s) => (s.lookup.barcode === lookup.barcode ? { ...s, lookup } : s));
}

/**
 * The copy of a product the phone already has, for opening it when looking it up again fails: this
 * app start's newest lookup, or else the saved recent scan. Only a product we have counts: a
 * barcode we didn't have may have been added since. Undefined when there's none, or when the code
 * isn't a product barcode.
 */
export function savedLookup(
  lookups: Record<string, ProductLookup>,
  recent: RecentScan[],
  scanned: string,
): ProductLookup | undefined {
  const barcode = normalizeBarcode(scanned);
  if (!barcode) return undefined;
  const lookup = lookups[barcode] ?? recent.find((s) => s.lookup.barcode === barcode)?.lookup;
  return lookup?.found && lookup.product ? lookup : undefined;
}

/** Reads saved scans back, dropping any entry that can't be read. */
export function readRecentScans(saved: unknown): RecentScan[] {
  if (!Array.isArray(saved)) return [];
  const scans: RecentScan[] = [];
  for (const entry of saved) {
    try {
      const e = entry as { scannedAt?: unknown; lookup?: unknown };
      if (typeof e.scannedAt !== 'string' || Number.isNaN(Date.parse(e.scannedAt))) continue;
      const lookup = readLookup(e.lookup);
      if (!lookup.found || !lookup.product) continue;
      scans.push({ scannedAt: e.scannedAt, lookup });
    } catch {
      // A saved entry from an older version of the app, or damaged: leave it out.
    }
  }
  return scans.slice(0, RECENT_SCANS_KEPT);
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Today", "Yesterday", a weekday within the last week ("Mon"), or a date ("Nov 2"). */
export function scanDateLabel(scannedAt: string, now: Date): string {
  const scanned = new Date(scannedAt);
  const days = Math.round((startOfDay(now) - startOfDay(scanned)) / 86_400_000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return WEEKDAYS[scanned.getDay()]!;
  const date = `${MONTHS[scanned.getMonth()]} ${scanned.getDate()}`;
  return scanned.getFullYear() === now.getFullYear() ? date : `${date}, ${scanned.getFullYear()}`;
}

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}
