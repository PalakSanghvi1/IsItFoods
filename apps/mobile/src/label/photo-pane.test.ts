import { describe, expect, it } from 'vitest';

import {
  fitPhoto,
  MIN_PHOTO_HEIGHT,
  paneLayout,
  PHOTO_BAR_HEIGHT,
  PHOTO_MARGIN,
  placeOf,
  placeRect,
  stepSize,
  textBoxHeights,
  zoomRect,
} from './photo-pane';

// An iPhone SE (375 by 667 points): 583 points under the title, 335 across inside the margins, and
// a keyboard about 260 points tall.
const SE = { available: 583, width: 335, keyboard: false };
const SE_TYPING = { available: 323, width: 335, keyboard: true };
// A Pro Max (430 by 932).
const PRO_MAX = { available: 809, width: 390, keyboard: false };

const PORTRAIT = { width: 1200, height: 1600 };
const LANDSCAPE = { width: 1600, height: 1200 };

describe('the photo area', () => {
  it('takes a large share of the screen by default, and leaves the list the rest', () => {
    expect(paneLayout(SE, PORTRAIT, 'medium')).toEqual({ photo: 262, bar: true, list: 265 });
    expect(paneLayout(PRO_MAX, PORTRAIT, 'medium')).toEqual({ photo: 364, bar: true, list: 389 });
  });

  it('adds up to the space under the title', () => {
    const layout = paneLayout(SE, PORTRAIT, 'small');
    expect(PHOTO_MARGIN + layout.photo + PHOTO_BAR_HEIGHT + layout.list).toBe(SE.available);
  });

  it('always leaves the list room on the smallest iPhones, even at its largest', () => {
    expect(paneLayout(SE, PORTRAIT, 'large')).toEqual({ photo: 327, bar: true, list: 200 });
  });

  it('shrinks while the keyboard is up, without the size buttons', () => {
    expect(paneLayout(SE_TYPING, PORTRAIT, 'medium')).toEqual({
      photo: 116,
      bar: false,
      list: 203,
    });
  });

  it('leaves room for the text box and "Check it" above the keyboard at every size', () => {
    for (const size of ['small', 'medium', 'large'] as const) {
      const { list } = paneLayout(SE_TYPING, PORTRAIT, size);
      expect(list).toBeGreaterThanOrEqual(200);
      expect(textBoxHeights(list).max).toBeLessThanOrEqual(list - 112);
    }
  });

  it('stays big enough to be worth looking at when space is short', () => {
    const tight = { available: 250, width: 335, keyboard: true };
    expect(paneLayout(tight, PORTRAIT, 'small').photo).toBe(MIN_PHOTO_HEIGHT);
  });

  it('is no taller than the whole photo at its width', () => {
    // 1,600 by 1,200 at 335 points across is 251 points tall.
    expect(paneLayout(SE, LANDSCAPE, 'medium').photo).toBe(251);
    expect(paneLayout(SE, LANDSCAPE, 'large').photo).toBe(251);
  });

  it('gives a typed list the whole screen', () => {
    expect(paneLayout(SE_TYPING, null, 'medium')).toEqual({ photo: 0, bar: false, list: 323 });
  });
});

describe('making the photo smaller or bigger', () => {
  it('steps through the sizes, and stops at either end', () => {
    expect(stepSize(SE, PORTRAIT, 'medium', 1)).toBe('large');
    expect(stepSize(SE, PORTRAIT, 'medium', -1)).toBe('small');
    expect(stepSize(SE, PORTRAIT, 'large', 1)).toBeNull();
    expect(stepSize(SE, PORTRAIT, 'small', -1)).toBeNull();
  });

  it('offers no bigger size that would look the same', () => {
    expect(stepSize(SE, LANDSCAPE, 'medium', 1)).toBeNull();
    expect(stepSize(SE, LANDSCAPE, 'medium', -1)).toBe('small');
  });
});

describe('fitting and zooming the photo', () => {
  it('fits the whole photo in the area', () => {
    const fit = fitPhoto(PORTRAIT, 335, 262);
    expect(fit.width).toBe(197);
    expect(fit.height).toBe(262);
  });

  it('zooms in until a pixel of the photo is about 1.5 points across', () => {
    expect(fitPhoto(PORTRAIT, 335, 262).maxZoom).toBeCloseTo(9.14, 2);
    expect(fitPhoto(LANDSCAPE, 335, 251).maxZoom).toBeCloseTo(7.16, 2);
  });

  it('always zooms a little, and never absurdly far', () => {
    expect(fitPhoto({ width: 400, height: 300 }, 335, 251).maxZoom).toBe(3);
    expect(fitPhoto({ width: 1600, height: 1600 }, 100, 100).maxZoom).toBe(10);
  });

  it('fills the area when the photo has no size', () => {
    expect(fitPhoto({ width: 0, height: 0 }, 335, 262)).toEqual({
      width: 335,
      height: 262,
      maxZoom: 3,
    });
  });

  it('zooms in around the tap, inside the photo', () => {
    const fit = { width: 200, height: 300, maxZoom: 9 };
    const middle = zoomRect(fit, 100, 150, 3);
    expect(middle.x).toBeCloseTo(66.67, 2);
    expect(middle.y).toBe(100);
    expect(middle.width).toBeCloseTo(66.67, 2);
    expect(middle.height).toBe(100);
    expect(zoomRect(fit, 0, 0, 3)).toMatchObject({ x: 0, y: 0 });
    const corner = zoomRect(fit, 200, 300, 3);
    expect(corner.x).toBeCloseTo(133.33, 2);
    expect(corner.y).toBe(200);
  });

  it('zooms no further than the photo allows', () => {
    expect(zoomRect({ width: 200, height: 300, maxZoom: 2 }, 100, 150, 3).width).toBe(100);
  });
});

describe('keeping the place on a zoomed photo when it changes size', () => {
  const big = fitPhoto(PORTRAIT, 335, 262);
  const small = fitPhoto(PORTRAIT, 335, 116);
  const zoomedIn = { offsetX: 100, offsetY: 200, width: 335, height: 262, zoom: 3 };

  it('notes the middle of what shows, and how big the photo is drawn', () => {
    const place = placeOf(big, zoomedIn);
    expect(place?.x).toBeCloseTo(267.5 / 3 / 197, 4);
    expect(place?.y).toBeCloseTo(331 / 3 / 262, 4);
    expect(place?.width).toBe(591);
  });

  it('notes nothing while the whole photo shows', () => {
    expect(placeOf(big, { ...zoomedIn, zoom: 1 })).toBeNull();
  });

  it('zooms the smaller photo to the same place, with the print the same size', () => {
    const place = placeOf(big, zoomedIn);
    const rect = placeRect(small, place);
    if (!rect || !place) throw new Error('expected a place');
    expect((rect.x + rect.width / 2) / small.width).toBeCloseTo(place.x, 4);
    expect((rect.y + rect.height / 2) / small.height).toBeCloseTo(place.y, 4);
    expect((small.width * small.width) / rect.width).toBeCloseTo(591, 4);
  });

  it('zooms no further than the photo allows', () => {
    const rect = placeRect(big, { x: 0.5, y: 0.5, width: 5000 });
    expect(rect?.width).toBeCloseTo(big.width / big.maxZoom, 4);
  });

  it('shows the whole photo when there was no place, or it would barely be zoomed', () => {
    expect(placeRect(small, null)).toBeNull();
    expect(placeRect(small, { x: 0.5, y: 0.5, width: small.width })).toBeNull();
  });
});

describe('the text box', () => {
  it('fits above the keyboard with its button', () => {
    expect(textBoxHeights(203)).toEqual({ min: 91, max: 91 });
  });

  it('has its usual height when there is room, and grows to fill it', () => {
    expect(textBoxHeights(400)).toEqual({ min: 140, max: 288 });
  });

  it('keeps a few lines however little room there is', () => {
    expect(textBoxHeights(50)).toEqual({ min: 88, max: 88 });
  });
});
