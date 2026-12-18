/**
 * Design tokens, taken from the screen mockup (the "Diet Scanner App Mock-up" canvas in Claude
 * Design). Screens use these names rather than raw values, so the look changes in one place.
 *
 * Plain TypeScript with no React Native imports, so the tests can run it in Node.
 */
import type { Verdict } from '@isitfoods/engine';

export const colors = {
  /** Screen background. */
  background: '#F4F6F5',
  /** Cards, chips, inputs and the selected segment. */
  surface: '#FFFFFF',
  /** Segmented-control track and image placeholders. */
  sunken: '#E3E9E6',
  /** Card and chip borders. */
  border: '#DCE2DF',
  /** Secondary buttons and text inputs. */
  borderStrong: '#C9D2CE',
  /** Lines between rows inside a card. */
  divider: '#E8ECEA',
  /** The dashed outline of "Add an ingredient". */
  borderDashed: '#9AA8A2',

  text: '#15201C',
  /** Longer explanations: reasons, "What it is", the ingredient list. */
  textBody: '#2E3A35',
  /** Secondary text: brand and date, hints, captions. */
  textMuted: '#4E5A55',

  /** Primary buttons, links, switches that are on, chosen diets. */
  accent: '#0F6E5C',
  accentPressed: '#0A4F42',
  /** The ring around the shutter button. */
  accentHalo: '#D3E6E0',
  /** The "On" chip for a setting. */
  accentSoft: '#E6F1EE',
  onAccent: '#FFFFFF',
  /** A button that deletes something for good. The mockup has none, so it's the No verdict's red. */
  danger: '#A3221B',
  dangerPressed: '#7E1812',
  switchOff: '#B9C4BF',
  /** Drop shadows (the selected segment, switch knobs), used with an opacity. */
  shadow: '#15201C',
} as const;

/** The camera viewfinder, which stays dark. */
export const camera = {
  background: '#0E1412',
  frame: '#FFFFFF',
  /** The scan line, and the frame once an ingredient list is found. */
  guide: '#4FD1B0',
  text: '#E8EEEB',
  foundBackground: '#17332B',
  foundText: '#9FE3CC',
  /** Behind text drawn over the live camera image, so it stays readable. */
  scrim: 'rgba(14, 20, 18, 0.65)',
} as const;

export interface Tone {
  background: string;
  text: string;
}

/**
 * The colors for each verdict, in chips, the verdict card and highlighted ingredients. The mockup
 * has no Incomplete state, so its neutral gray is ours.
 */
export const verdictTones: Record<Verdict, Tone> = {
  yes: { background: '#E2F1E8', text: '#17633F' },
  cant_confirm: { background: '#FFF0D1', text: '#7A4B00' },
  incomplete: { background: '#E8ECEA', text: '#3A4641' },
  no: { background: '#FCE6E3', text: '#A3221B' },
};

/** An ingredient a verified rule settled, and the "Custom" preset chip. */
export const verifiedTone: Tone = { background: '#E4ECFA', text: '#1D4F9E' };

export const verdictLabels: Record<Verdict, string> = {
  yes: 'Yes',
  cant_confirm: "Can't confirm",
  incomplete: 'Incomplete',
  no: 'No',
};

/**
 * Font families, one per weight: each weight of a Google font loads as its own family, so text
 * picks a family instead of setting `fontWeight`. The names are the keys `useFonts` registers.
 */
export const fonts = {
  regular: 'Figtree_400Regular',
  medium: 'Figtree_500Medium',
  semibold: 'Figtree_600SemiBold',
  bold: 'Figtree_700Bold',
  extrabold: 'Figtree_800ExtraBold',
  mono: 'IBMPlexMono_400Regular',
  monoMedium: 'IBMPlexMono_500Medium',
} as const;

export interface TextStyleToken {
  fontFamily: string;
  fontSize: number;
  lineHeight?: number;
  letterSpacing?: number;
}

/** The type scale. Line heights are in points, as React Native wants them. */
export const textStyles = {
  /** The app's name, and screen titles like "Result" and "My diets". */
  screenTitle: { fontFamily: fonts.extrabold, fontSize: 20, letterSpacing: -0.2 },
  /** The verdict card's heading and an ingredient's name on its own screen. */
  verdictTitle: { fontFamily: fonts.extrabold, fontSize: 22, lineHeight: 26 },
  productName: { fontFamily: fonts.extrabold, fontSize: 19 },
  /** A card's heading on My diets, like "Vegetarian" or "My overrides". */
  cardTitle: { fontFamily: fonts.extrabold, fontSize: 17 },
  /** Section headings like "Why", "Recent scans" and "What would settle it". */
  heading: { fontFamily: fonts.bold, fontSize: 15 },
  /** Names in lists: ingredients, products, diets. */
  itemTitle: { fontFamily: fonts.bold, fontSize: 15 },
  /** Lighter names in lists, like an override's ingredient. */
  listItem: { fontFamily: fonts.semibold, fontSize: 15 },
  body: { fontFamily: fonts.regular, fontSize: 15, lineHeight: 22 },
  /** A setting's label next to its switch. */
  setting: { fontFamily: fonts.regular, fontSize: 15, lineHeight: 20 },
  bodySmall: { fontFamily: fonts.regular, fontSize: 14, lineHeight: 20 },
  caption: { fontFamily: fonts.regular, fontSize: 13, lineHeight: 19 },
  /** Short messages under a field, like "Type an ingredient first." */
  captionStrong: { fontFamily: fonts.semibold, fontSize: 13, lineHeight: 19 },
  fine: { fontFamily: fonts.regular, fontSize: 12, lineHeight: 18 },
  button: { fontFamily: fonts.bold, fontSize: 15 },
  /** Buttons side by side, like "Always OK" and "Always avoid". */
  buttonSmall: { fontFamily: fonts.bold, fontSize: 14 },
  /** A text field's label. */
  fieldLabel: { fontFamily: fonts.semibold, fontSize: 14 },
  /** What the shopper types. 16 points, so iOS doesn't zoom in. */
  input: { fontFamily: fonts.regular, fontSize: 16 },
  segment: { fontFamily: fonts.semibold, fontSize: 14 },
  /** Diet names in "Checking for". */
  pill: { fontFamily: fonts.semibold, fontSize: 13 },
  chip: { fontFamily: fonts.bold, fontSize: 12 },
  /** Ingredient lists, as printed on the label. */
  label: { fontFamily: fonts.mono, fontSize: 13, lineHeight: 22 },
} as const satisfies Record<string, TextStyleToken>;

export type TextVariant = keyof typeof textStyles;

export const radii = {
  highlight: 4,
  /** A product's photo in a list. */
  thumbnail: 8,
  control: 10,
  button: 12,
  tile: 14,
  card: 16,
  camera: 24,
  pill: 999,
} as const;

export const spacing = {
  /** Left and right margin of every screen. */
  gutter: 20,
  /** Between sections on a screen. */
  section: 16,
  /** Inside a card. */
  card: 14,
  xs: 4,
  sm: 6,
  md: 8,
  lg: 12,
} as const;

/** Apple's minimum touch target. */
export const minTouchTarget = 44;
