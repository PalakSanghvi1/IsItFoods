/**
 * Label photos waiting to be read, by id. The scan screen hands a photo to the label screen
 * through this rather than the route's params: params are encoded and decoded on the way, which
 * can change a file path with "%" in it. Plain TypeScript, so the tests run it in Node.
 */
import type { LabelPhoto } from './read-label';

const photos = new Map<string, LabelPhoto>();
let last = 0;

/** Keeps the photo for the label screen, and returns its id. */
export function keepPhoto(photo: LabelPhoto): string {
  const id = String(++last);
  photos.set(id, photo);
  return id;
}

/** The photo kept under this id, if there is one. */
export function keptPhoto(id: string | undefined): LabelPhoto | undefined {
  return id === undefined ? undefined : photos.get(id);
}

/** Forgets every photo, when the app starts over after "Delete my data". */
export function forgetPhotos(): void {
  photos.clear();
}
