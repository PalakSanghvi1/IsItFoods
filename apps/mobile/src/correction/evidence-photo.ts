/**
 * Adding a photo as evidence: a screenshot or photo from the library (usually the maker's reply),
 * or a new photo of the package. Either is shrunk to a JPEG of a few hundred kilobytes, like a
 * label photo, before it's sent.
 */
import * as ImagePicker from 'expo-image-picker';

import { shrinkPhoto } from '../label/take-photo';
import type { EvidencePhoto } from './submit';

export type PickResult =
  | { kind: 'picked'; photo: EvidencePhoto }
  | { kind: 'cancelled' }
  /** The shopper said no to the camera. */
  | { kind: 'denied' };

/** iOS's photo picker needs no permission: the shopper picks, and the app sees only that photo. */
export async function chooseEvidencePhoto(): Promise<PickResult> {
  return picked(await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 1 }));
}

export async function takeEvidencePhoto(): Promise<PickResult> {
  const permission = await ImagePicker.requestCameraPermissionsAsync();
  if (!permission.granted) return { kind: 'denied' };
  return picked(await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 1 }));
}

async function picked(result: ImagePicker.ImagePickerResult): Promise<PickResult> {
  const asset = result.canceled ? undefined : result.assets[0];
  if (!asset) return { kind: 'cancelled' };
  return { kind: 'picked', photo: await shrinkPhoto(asset.uri, asset.width, asset.height) };
}
