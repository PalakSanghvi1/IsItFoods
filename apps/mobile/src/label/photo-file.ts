/**
 * How the label photo goes into the upload form. Expo SDK 58 replaces the global fetch with
 * expo/fetch, which can't send React Native's `{ uri, name, type }` file parts: it rejects them
 * with "Unsupported FormDataPart implementation", before anything is sent. It sends
 * expo-file-system's File, which reads the photo from the phone and takes its type from the
 * extension: image/jpeg for the .jpg that takeLabelPhoto saves.
 */
import { File } from 'expo-file-system';

import type { PhotoPart } from './read-label';

export const photoFile: PhotoPart = (photo) => new File(photo.uri);
