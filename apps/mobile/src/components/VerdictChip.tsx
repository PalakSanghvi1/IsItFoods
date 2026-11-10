import type { Verdict } from '@isitfoods/engine';
import { StyleSheet, View } from 'react-native';

import { radii, spacing, verdictLabels, verdictTones } from '../theme/tokens';
import { AppText } from './AppText';
import { Icon, type IconName } from './Icon';

const icons: Record<Verdict, IconName> = {
  yes: 'verdict-yes',
  cant_confirm: 'verdict-cant-confirm',
  incomplete: 'verdict-incomplete',
  no: 'verdict-no',
};

/** A diet's verdict as a small chip with its icon, like "Jain: No" in the recent scans. */
export function VerdictChip({ diet, verdict }: { diet: string; verdict: Verdict }) {
  const tone = verdictTones[verdict];
  return (
    <View style={[styles.chip, { backgroundColor: tone.background }]}>
      <Icon name={icons[verdict]} size={12} color={tone.text} strokeWidth={2.5} />
      <AppText variant="chip" color={tone.text}>
        {diet}: {verdictLabels[verdict]}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingVertical: 3,
    paddingHorizontal: spacing.md,
    borderRadius: radii.pill,
  },
});
