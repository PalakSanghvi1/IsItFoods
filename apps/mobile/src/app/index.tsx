import { knowledgeBase as kb } from '@isitfoods/engine';
import { router } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppText } from '../components/AppText';
import { Icon } from '../components/Icon';
import { VerdictChip } from '../components/VerdictChip';
import { dietName, enabledDiets } from '../diets/preferences';
import { usePreferences } from '../diets/PreferencesProvider';
import { checkLabel, SAMPLE_LABEL } from '../engine-check';
import { colors, minTouchTarget, radii, spacing } from '../theme/tokens';

/**
 * The home screen's header and "Checking for" line, from the mockup's scan screen. Until the scan
 * screen arrives, a sample label checked with the shopper's own diets stands in for the camera.
 */
export default function HomeScreen() {
  const { prefs } = usePreferences();
  const check = checkLabel(prefs, SAMPLE_LABEL);

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'left', 'right']}>
      <View style={styles.header}>
        <AppText variant="screenTitle" accessibilityRole="header">
          [App name]
        </AppText>
        <Pressable
          onPress={() => router.push('/diets')}
          accessibilityRole="button"
          accessibilityLabel="My diets and settings"
          style={styles.dietsButton}
        >
          <Icon name="sliders" size={20} />
        </Pressable>
      </View>
      <View style={styles.checking}>
        <AppText variant="bodySmall" color={colors.textMuted}>
          Checking for
        </AppText>
        {enabledDiets(prefs, kb).map((diet) => (
          <View key={diet.id} style={styles.pill}>
            <AppText variant="pill">{dietName(diet, prefs.diets[diet.id]!)}</AppText>
          </View>
        ))}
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
          A sample label, checked on this phone with your diets. The scan screen will replace this
          one.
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
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 20,
    paddingBottom: 10,
    paddingHorizontal: spacing.gutter,
  },
  dietsButton: {
    width: minTouchTarget,
    height: minTouchTarget,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: minTouchTarget / 2,
  },
  checking: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.gutter,
    paddingBottom: 14,
  },
  pill: {
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.pill,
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
