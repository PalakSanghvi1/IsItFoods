import { describe, expect, it } from 'vitest';

import { keepPhoto, keptPhoto } from './photo-store';

describe('photo store', () => {
  it('hands a photo over by id, with its path untouched', () => {
    const photo = {
      uri: 'file:///var/mobile/Containers/Data/Library/Caches/%2540anonymous%252Fapp/label.jpg',
      width: 1200,
      height: 1600,
    };
    const id = keepPhoto(photo);
    expect(keptPhoto(id)).toEqual(photo);
    expect(keepPhoto(photo)).not.toBe(id);
  });

  it('has nothing for an unknown or missing id', () => {
    expect(keptPhoto('nope')).toBeUndefined();
    expect(keptPhoto(undefined)).toBeUndefined();
  });
});
