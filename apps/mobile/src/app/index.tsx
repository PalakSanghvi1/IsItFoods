import { ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppText } from '../components/AppText';
import { VerdictChip } from '../components/VerdictChip';
import { checkLabel, SAMPLE_LABEL } from '../engine-check';
import { colors, radii, spacing } from '../theme/tokens';

// Checked once, when the app starts.
const check = checkLabel(SAMPLE_LABEL);

/** A placeholder home screen until the scan screen arrives: it shows the rules engine runs here. */
export default function HomeScreen() {
  return (
    <SafeAreaView style={styles.screen} edges={['top', 'left', 'right']}>
      <View style={styles.header}>
        <AppText variant="screenTitle">[App name]</AppText>
      </View>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.card}>
          <AppText variant="heading">Rules engine</AppText>
          <AppText variant="caption" color={colors.textMuted}>
            Ingredient database {check.version} · {check.ingredients} ingredients
          </AppText>
          <AppText variant="label" color={colors.textBody} style={styles.label}>
            {SAMPLE_LABEL}
          </AppText>
          <View style={styles.chips}>
            {check.results.map((r) => (
              <VerdictChip key={r.name} diet={r.name} verdict={r.verdict} />
            ))}
          </View>
        </View>
        <AppText variant="fine" color={colors.textMuted}>
          A sample label, checked on this phone. The scan screen will replace this one.
        </AppText>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.background,
  },
  header: {
    paddingTop: 20,
    paddingBottom: 10,
    paddingHorizontal: spacing.gutter,
  },
  content: {
    gap: spacing.section,
    paddingHorizontal: spacing.gutter,
    paddingBottom: 28,
  },
  card: {
    gap: spacing.md,
    padding: spacing.card,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.card,
  },
  label: {
    paddingVertical: spacing.xs,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
});
