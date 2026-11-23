import type { CameraView } from 'expo-camera';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';

import type { LabelPhoto } from './read-label';

/**
 * The longest side of the photo sent for reading. An iPhone takes photos about 4,000 pixels
 * across; 1,600 still shows small print clearly, and keeps the upload to a few hundred kilobytes,
 * well under the 3.75 MB the label-reading function accepts.
 */
const LONG_SIDE = 1600;
/** JPEG quality: 0.8 keeps text edges sharp at a fraction of the size. */
const QUALITY = 0.8;

/** Takes a photo of the ingredient list, shrunk and compressed for sending. */
export async function takeLabelPhoto(camera: CameraView): Promise<LabelPhoto> {
  const shot = await camera.takePictureAsync({ quality: 1 });
  return shrinkPhoto(shot.uri, shot.width, shot.height);
}

/**
 * A photo or screenshot shrunk to LONG_SIDE and saved as a JPEG, for sending. Saving it again
 * also leaves out the original's metadata, such as where it was taken.
 */
export async function shrinkPhoto(uri: string, width: number, height: number): Promise<LabelPhoto> {
  const context = ImageManipulator.manipulate(uri);
  if (Math.max(width, height) > LONG_SIDE) {
    context.resize(width >= height ? { width: LONG_SIDE } : { height: LONG_SIDE });
  }
  const image = await context.renderAsync();
  const saved = await image.saveAsync({ compress: QUALITY, format: SaveFormat.JPEG });
  return { uri: saved.uri, width: saved.width, height: saved.height };
}
