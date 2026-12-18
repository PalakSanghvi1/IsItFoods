/**
 * How big the label photo is on the label screen, so the shopper can compare it with the list read
 * from it: the photo stays in a fixed area at the top, and the list scrolls below it. The area takes
 * a share of the space under the screen's title, smaller while the keyboard is up. The list always
 * keeps room for the text box and "Check it", at the shopper's text size: on the smallest iPhones
 * with the keyboard up, the photo shrinks to a strip or hides. Plain TypeScript, so the tests run it
 * in Node.
 */
import { minTouchTarget, spacing } from '../theme/tokens';

/** The shopper can make the photo smaller or bigger. */
export type PhotoSize = 'small' | 'medium' | 'large';

const SIZES: readonly PhotoSize[] = ['small', 'medium', 'large'];

/** The share of the space under the title the photo takes at each size, with the keyboard down or up. */
const SHARE: Record<PhotoSize, { rest: number; keyboard: number }> = {
  small: { rest: 0.3, keyboard: 0.28 },
  medium: { rest: 0.45, keyboard: 0.36 },
  large: { rest: 0.62, keyboard: 0.46 },
};

/** The photo is never shorter than this when there's room for it, so it's worth looking at. */
export const MIN_PHOTO_HEIGHT = 96;

/**
 * With less room than that, the list wins: a photo this tall still shows a line of zoomed-in print,
 * and with less room still it hides until the keyboard goes down. Only the smallest screens with
 * the keyboard up get there.
 */
export const MIN_PEEK_HEIGHT = 64;

/**
 * Around the text box once it's scrolled to the top of the list, at the standard text size: the
 * gaps above it and between its parts, its label's line, and "Check it", which is 50 points tall
 * until its text needs more.
 */
const TEXT_BOX_GAPS = 44;
const LABEL_LINE = 18;
const BUTTON = { height: 50, line: 20 };
/**
 * The text box at the standard text size: its least height under the photo, its least without one,
 * and its usual height. With larger text, the least heights grow to three lines and one line.
 */
const TEXT_BOX = { least: 88, tiny: 64, usual: 140 };
/** A line of the text box's text, and its padding and border. */
const INPUT = { line: 20, padding: 26 };

function boxLines(lines: number, fontScale: number): number {
  return Math.round(INPUT.padding + lines * INPUT.line * Math.max(1, fontScale));
}

/**
 * The height around the text box, at the shopper's text size (iOS's Larger Text setting), so the
 * box and "Check it" still fit above the keyboard when the text is bigger.
 */
export function textBoxChrome(fontScale: number): number {
  const scale = Math.max(1, fontScale);
  return Math.round(
    TEXT_BOX_GAPS + LABEL_LINE * scale + Math.max(BUTTON.height, BUTTON.line * scale),
  );
}

/** Under the photo the list keeps room for the text box at its least, its label and "Check it". */
function minListHeight(fontScale: number): number {
  return Math.max(TEXT_BOX.least, boxLines(3, fontScale)) + textBoxChrome(fontScale);
}

/** The strip under the photo, with the zoom hint and the size buttons. Hidden while typing. */
export const PHOTO_BAR_HEIGHT = minTouchTarget + spacing.md;

/** The space above the photo. */
export const PHOTO_MARGIN = spacing.xs;

export interface Dimensions {
  width: number;
  height: number;
}

export interface Space {
  /** The height under the screen's title, down to the keyboard when it's up. */
  available: number;
  /** The photo area's width. */
  width: number;
  keyboard: boolean;
  /** The shopper's text size, as a multiple of the standard size. */
  fontScale: number;
}

export interface PaneLayout {
  /** The photo area's height, or 0 without a photo or room for one. */
  photo: number;
  /** Whether the strip with the size buttons shows. */
  bar: boolean;
  /** The height left for the list. */
  list: number;
}

/** Where the photo and the list go, for a photo (or none, for a typed list) at a size. */
export function paneLayout(space: Space, photo: Dimensions | null, size: PhotoSize): PaneLayout {
  const available = Math.max(0, space.available);
  if (!photo) return { photo: 0, bar: false, list: available };
  const mode = space.keyboard ? 'keyboard' : 'rest';
  const bar = !space.keyboard;
  const chrome = PHOTO_MARGIN + (bar ? PHOTO_BAR_HEIGHT : 0);
  // No taller than the whole photo at the area's width: more would only add empty space.
  const whole = isSized(photo) ? (space.width * photo.height) / photo.width : Infinity;
  // The most the photo can take and still leave the list its room.
  const room = available - chrome - minListHeight(space.fontScale);
  const wanted = available * SHARE[size][mode];
  const height =
    room >= MIN_PHOTO_HEIGHT
      ? Math.round(Math.max(MIN_PHOTO_HEIGHT, Math.min(wanted, whole, room)))
      : room >= MIN_PEEK_HEIGHT
        ? Math.round(room)
        : 0;
  if (height === 0) return { photo: 0, bar: false, list: available };
  return { photo: height, bar, list: Math.max(0, available - chrome - height) };
}

/**
 * The next size up (`1`) or down (`-1`), or null when there's none, or when it wouldn't change the
 * photo's height: a wide photo is already whole at a smaller size.
 */
export function stepSize(
  space: Space,
  photo: Dimensions,
  size: PhotoSize,
  step: 1 | -1,
): PhotoSize | null {
  const next = SIZES[SIZES.indexOf(size) + step];
  if (next === undefined) return null;
  const now = paneLayout(space, photo, size).photo;
  return paneLayout(space, photo, next).photo === now ? null : next;
}

export interface FittedPhoto {
  /** The whole photo's size in the area, before zooming. */
  width: number;
  height: number;
  /** How far the shopper can zoom in. */
  maxZoom: number;
}

/** How far in a pinch can zoom at least, and at most. */
const ZOOM_LIMITS = { min: 3, max: 10 };
/** At the deepest zoom, one pixel of the photo is about this many points across. */
const POINTS_PER_PIXEL = 1.5;

/**
 * The whole photo fitted in an area of this size, and how far it can zoom in: until one of its
 * pixels is about 1.5 points across, enough to read small print in a 1,600-pixel photo.
 */
export function fitPhoto(photo: Dimensions, width: number, height: number): FittedPhoto {
  if (!isSized(photo) || width <= 0 || height <= 0) {
    return { width: Math.max(0, width), height: Math.max(0, height), maxZoom: ZOOM_LIMITS.min };
  }
  const scale = Math.min(width / photo.width, height / photo.height);
  const fitted = {
    width: Math.round(photo.width * scale),
    height: Math.round(photo.height * scale),
  };
  const zoom = (POINTS_PER_PIXEL * photo.width) / fitted.width;
  return { ...fitted, maxZoom: Math.min(ZOOM_LIMITS.max, Math.max(ZOOM_LIMITS.min, zoom)) };
}

/** How far a double tap zooms in. */
export const DOUBLE_TAP_ZOOM = 3;

/** Above this zoom, the photo counts as zoomed in. */
export const ZOOMED_IN = 1.01;

/** Whether the photo has reached a zoom, give or take the rounding of its fitted size. */
export function sameZoom(zoom: number, target: number): boolean {
  return target > 0 && Math.abs(zoom / target - 1) < 0.02;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The part of the fitted photo to show when zooming in by `zoom` around a point on it, kept inside
 * the photo.
 */
export function zoomRect(fit: FittedPhoto, x: number, y: number, zoom: number): Rect {
  const scale = Math.max(1, Math.min(zoom, fit.maxZoom));
  const width = fit.width / scale;
  const height = fit.height / scale;
  return {
    x: clamp(x - width / 2, 0, fit.width - width),
    y: clamp(y - height / 2, 0, fit.height - height),
    width,
    height,
  };
}

/** What shows of the zoomed photo: its scroll offset, the area's size, and the zoom. */
export interface PhotoView {
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
  zoom: number;
}

/**
 * Where the shopper is looking on a zoomed-in photo: the middle of what shows, as a share of the
 * photo's width and height, and how wide the whole photo is drawn, in points.
 */
export interface PhotoPlace {
  x: number;
  y: number;
  width: number;
}

/** Where the shopper is looking, or null when the whole photo shows. */
export function placeOf(fit: FittedPhoto, view: PhotoView): PhotoPlace | null {
  if (view.zoom <= ZOOMED_IN || fit.width <= 0 || fit.height <= 0) return null;
  return {
    x: clamp((view.offsetX + view.width / 2) / view.zoom / fit.width, 0, 1),
    y: clamp((view.offsetY + view.height / 2) / view.zoom / fit.height, 0, 1),
    width: fit.width * view.zoom,
  };
}

/**
 * The part of the photo to zoom to so the shopper sees the same place, with the print the same
 * size, once the photo's area has changed size; null to show the whole photo.
 */
export function placeRect(fit: FittedPhoto, place: PhotoPlace | null): Rect | null {
  if (!place || fit.width <= 0 || fit.height <= 0) return null;
  const zoom = Math.min(fit.maxZoom, place.width / fit.width);
  if (zoom <= ZOOMED_IN) return null;
  return zoomRect(fit, place.x * fit.width, place.y * fit.height, zoom);
}

/**
 * How tall the text box can be in a list area of this height, so the box and "Check it" both show
 * above the keyboard. A longer list scrolls inside the box, which keeps the cursor in view. The box
 * always shows a line: with the largest text on the smallest iPhones, "Check it" may then sit just
 * below, where scrolling to it closes the keyboard.
 */
export function textBoxHeights(list: number, fontScale: number): { min: number; max: number } {
  const least = Math.max(TEXT_BOX.tiny, boxLines(1, fontScale));
  const max = Math.max(least, Math.round(list - textBoxChrome(fontScale)));
  return { min: Math.min(TEXT_BOX.usual, max), max };
}

function isSized(photo: Dimensions): boolean {
  return photo.width > 0 && photo.height > 0;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}
