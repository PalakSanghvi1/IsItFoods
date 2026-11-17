/**
 * Package photos from Open Food Facts. The database keeps where each product's front photo is on
 * images.openfoodfacts.org (the product_photos table), and the app builds the link, so a photo
 * can only ever load from there. Plain TypeScript with no React Native imports, so the tests run
 * it in Node.
 */

/** Where a photo is, as product_photos keeps it, such as "004/400/008/3779/front_en.9". */
const PHOTO_PATH = /^[0-9]+(\/[0-9]+)*\/front_[a-z]{2}\.[0-9]+$/;

/** The credit Open Food Facts' photo license, CC BY-SA 3.0, asks for, under one photo or several. */
export function photoCredit(photos: number): string {
  return `Package ${photos === 1 ? 'photo' : 'photos'} from Open Food Facts contributors, under CC BY-SA 3.0.`;
}
export const PHOTO_LICENSE_URL = 'https://creativecommons.org/licenses/by-sa/3.0/';

/** A photo's path from the database or a saved scan, or null if it isn't one. */
export function readPhoto(value: unknown): string | null {
  return typeof value === 'string' && PHOTO_PATH.test(value) ? value : null;
}

/** The photo's link: "small" is 200 pixels on its longer side, for lists, and "large" is 400. */
export function photoUrl(path: string, size: 'small' | 'large'): string {
  return `https://images.openfoodfacts.org/images/products/${path}.${size === 'small' ? 200 : 400}.jpg`;
}
