// Each weight from its own folder: the packages' main entry pulls every weight into the app.
import { Figtree_400Regular } from '@expo-google-fonts/figtree/400Regular';
import { Figtree_500Medium } from '@expo-google-fonts/figtree/500Medium';
import { Figtree_600SemiBold } from '@expo-google-fonts/figtree/600SemiBold';
import { Figtree_700Bold } from '@expo-google-fonts/figtree/700Bold';
import { Figtree_800ExtraBold } from '@expo-google-fonts/figtree/800ExtraBold';
import { IBMPlexMono_400Regular } from '@expo-google-fonts/ibm-plex-mono/400Regular';
import { IBMPlexMono_500Medium } from '@expo-google-fonts/ibm-plex-mono/500Medium';

import { fonts } from './tokens';

/** The font files for `useFonts`, keyed by the family names in `fonts`. */
export const fontFiles = {
  [fonts.regular]: Figtree_400Regular,
  [fonts.medium]: Figtree_500Medium,
  [fonts.semibold]: Figtree_600SemiBold,
  [fonts.bold]: Figtree_700Bold,
  [fonts.extrabold]: Figtree_800ExtraBold,
  [fonts.mono]: IBMPlexMono_400Regular,
  [fonts.monoMedium]: IBMPlexMono_500Medium,
};
