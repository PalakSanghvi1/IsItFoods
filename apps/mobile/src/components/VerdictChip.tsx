import type { Verdict } from '@isitfoods/engine';
import { StyleSheet, View } from 'react-native';

import { radii, verdictLabels, verdictTones } from '../theme/tokens';
import { AppText } from './AppText';

/** A diet's verdict as a small chip, like "Jain: No" in the recent scans. */
export function VerdictChip({ diet, verdict }: { diet: string; verdict: Verdict }) {
  const tone = verdictTones[verdict];
  return (
    <View style={[styles.chip, { backgroundColor: tone.background }]}>
      <AppText variant="chip" color={tone.text}>
        {diet}: {verdictLabels[verdict]}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  chip: {
    paddingVertical: 3,
    paddingHorizontal: 8,
    borderRadius: radii.pill,
  },
});
