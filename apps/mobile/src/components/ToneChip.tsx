import { StyleSheet, View } from 'react-native';

import { radii, spacing, type Tone } from '../theme/tokens';
import { AppText } from './AppText';

/** A small colored label, like "Can't confirm" next to an ingredient. */
export function ToneChip({ label, tone }: { label: string; tone: Tone }) {
  return (
    <View style={[styles.chip, { backgroundColor: tone.background }]}>
      <AppText variant="chip" color={tone.text}>
        {label}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  chip: {
    alignSelf: 'flex-start',
    paddingVertical: 2,
    paddingHorizontal: spacing.md,
    borderRadius: radii.pill,
  },
});
