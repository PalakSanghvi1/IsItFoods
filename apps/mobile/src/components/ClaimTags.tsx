import { StyleSheet, View } from 'react-native';

import { colors, radii, spacing } from '../theme/tokens';
import { AppText } from './AppText';

/**
 * Claims from the package, such as "Gluten free", as outlined tags, so they read as part of the
 * product's description and not as a verdict. Nothing when there are none.
 */
export function ClaimTags({ labels }: { labels: string[] }) {
  if (labels.length === 0) return null;
  return (
    <View style={styles.row}>
      {labels.map((label) => (
        <View key={label} style={styles.tag}>
          <AppText variant="chip" color={colors.textBody}>
            {label}
          </AppText>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  tag: {
    paddingVertical: 1,
    paddingHorizontal: spacing.md,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.pill,
  },
});
