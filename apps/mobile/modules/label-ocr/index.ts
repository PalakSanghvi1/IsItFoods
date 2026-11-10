/**
 * Reads the text in a label photo on the phone with Apple Vision (build plan step 4.5). The native
 * side is `ios/LabelOcrModule.swift`, a local Expo module that autolinking finds in `modules/`.
 *
 * It's only in the development build: Expo Go doesn't have it, and `isAvailable` says so.
 */
import { requireOptionalNativeModule } from 'expo';

/** One line of text, with its box as fractions of the photo, from the top left. */
export interface OcrLine {
  text: string;
  /** Vision's confidence, from 0 to 1. */
  confidence: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OcrResult {
  /** In Vision's reading order. */
  lines: OcrLine[];
  /** The photo's size in pixels, upright. */
  width: number;
  height: number;
  /** How long Vision took, in milliseconds. */
  durationMs: number;
}

export interface RecognizeOptions {
  /** Vision's fast mode, for live guidance. Defaults to accurate. */
  fast?: boolean;
  /** Let Vision correct words toward its dictionary. Defaults to off. */
  languageCorrection?: boolean;
}

interface LabelOcrNative {
  recognizeText(uri: string, options: Required<RecognizeOptions>): Promise<OcrResult>;
}

const native = requireOptionalNativeModule<LabelOcrNative>('LabelOcr');

/** False in Expo Go, which doesn't have this native module. */
export const isAvailable = native !== null;

/** Reads the text in the photo at `uri`, a file URI such as the camera returns. */
export async function recognizeText(
  uri: string,
  options: RecognizeOptions = {},
): Promise<OcrResult> {
  if (!native) throw new Error('Reading labels needs the development build of the app');
  return native.recognizeText(uri, {
    fast: options.fast ?? false,
    languageCorrection: options.languageCorrection ?? false,
  });
}
