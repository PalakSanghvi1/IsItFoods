/** Dates and names as the page writes them. Plain and tested. */

const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');

/** Today as YYYY-MM-DD in UTC, as the function and the database count it. */
export function todayUtc(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/** "2h" since then, as the queue's cards show it. */
export function shortAge(then: string, now: Date): string {
  const minutes = Math.max(0, Math.floor((now.getTime() - new Date(then).getTime()) / 60_000));
  if (minutes < 60) return `${Math.max(1, minutes)}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/** "2 hours ago". */
export function longAge(then: string, now: Date): string {
  const short = shortAge(then, now);
  const count = Number.parseInt(short, 10);
  const unit = { m: 'minute', h: 'hour', d: 'day' }[short.at(-1) as 'm' | 'h' | 'd'];
  return `${count} ${unit}${count === 1 ? '' : 's'} ago`;
}

/** "Oct 20, 2026", of a date (YYYY-MM-DD) as it is, or of a moment where the owner is. */
export function dayMonthYear(value: string): string {
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (date) return `${MONTHS[Number(date[2]) - 1]} ${Number(date[3])}, ${date[1]}`;
  const moment = new Date(value);
  return `${MONTHS[moment.getMonth()]} ${moment.getDate()}, ${moment.getFullYear()}`;
}

const LISTS: Record<string, string> = {
  label_photo: 'Label photo',
  usda: 'USDA list',
  open_food_facts: 'Open Food Facts list',
};

/** "USDA list from Nov 23, 2021". */
export function listOrigin(source: string, date: string): string {
  return `${LISTS[source] ?? 'List'} from ${dayMonthYear(date)}`;
}

/**
 * A stored 14-digit barcode as it's usually printed under the bars, as the app shows it: a UPC-A as
 * "0 44000 08377 9", an EAN-13 as "5 330503 434565". A UPC-E is stored as its UPC-A.
 */
export function printedBarcode(barcode: string): string {
  if (barcode.startsWith('00')) return barcode.slice(2).replace(/^(.)(.{5})(.{5})/, '$1 $2 $3 ');
  if (barcode.startsWith('0')) return barcode.slice(1).replace(/^(.)(.{6})/, '$1 $2 ');
  return barcode;
}

/** The model as people say it: "Claude Haiku 5.5". */
export function modelName(model: string): string {
  const [, name, ...version] = model.split('-');
  if (!model.startsWith('claude-') || !name) return model;
  return `Claude ${name.charAt(0).toUpperCase()}${name.slice(1)} ${version.join('.')}`.trim();
}

/** A shopper's link as it's shown, with the host that really is the host. Null if it can't be opened. */
export function shownLink(link: string): { href: string; host: string } | null {
  try {
    const url = new URL(link);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return { href: url.href, host: url.host };
  } catch {
    return null;
  }
}

/** "a, b and c". */
export function joinAnd(words: readonly string[]): string {
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}
