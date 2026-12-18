import { ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { APP_NAME } from '../app-name';
import { AppText } from '../components/AppText';
import { Card, PrimaryButton } from '../components/controls';
import { MyDiets } from '../components/my-diets/MyDiets';
import { PolicyLink } from '../components/privacy/PolicyLink';
import { enabledDiets, finishOnboarding } from '../diets/preferences';
import { usePreferences } from '../diets/PreferencesProvider';
import { useKnowledge } from '../knowledge/KnowledgeProvider';
import { DELETED, NOT_CLEARED, PHONE_CLEARED } from '../privacy/delete-data';
import { useStartOver } from '../privacy/StartOverProvider';
import { CHECK_PACKAGE_NOTE } from '../result/check-package';
import { colors, spacing } from '../theme/tokens';

/**
 * The first-run screen: pick the diets to check products for. Overrides and the app-wide setting
 * wait for My diets. Finishing it opens the scan screen. After "Delete my data" (or clearing only the
 * phone) it opens again, and says why first.
 */
export default function WelcomeScreen() {
  const { prefs, update } = usePreferences();
  const { kb } = useKnowledge();
  const { startedOver, notCleared } = useStartOver();
  const picked = enabledDiets(prefs, kb).length > 0;
  // Only "deleted" once our server has said so.
  const note = startedOver === 'deleted' ? DELETED : PHONE_CLEARED;

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'left', 'right', 'bottom']}>
      <ScrollView contentContainerStyle={styles.content}>
        {startedOver !== null && (
          <Card style={styles.deleted}>
            <AppText variant="cardTitle" accessibilityRole="header">
              {note.title}
            </AppText>
            <AppText variant="bodySmall" color={colors.textBody}>
              {note.detail}
            </AppText>
            {notCleared && (
              <AppText variant="bodySmall" color={colors.textBody}>
                {NOT_CLEARED}
              </AppText>
            )}
          </Card>
        )}
        <View style={styles.intro}>
          <AppText variant="screenTitle" accessibilityRole="header">
            {APP_NAME}
          </AppText>
          <AppText variant="body" color={colors.textBody}>
            Scan a packaged food to see whether it fits your diet. When an ingredient could come
            from a plant or an animal and nothing settles it, you’ll see “Can’t confirm” instead of
            a guess.
          </AppText>
          <AppText variant="bodySmall" color={colors.textMuted}>
            {CHECK_PACKAGE_NOTE}
          </AppText>
          <AppText variant="bodySmall" color={colors.textMuted}>
            There’s no account to make. Our server knows this phone by a random ID, and your diets
            stay on the phone.
          </AppText>
          <PolicyLink />
        </View>
        <MyDiets firstRun />
      </ScrollView>
      <View style={styles.footer}>
        <PrimaryButton
          label="Start scanning"
          disabled={!picked}
          onPress={() => update((p) => finishOnboarding(p, kb))}
        />
        <AppText variant="caption" color={colors.textMuted} style={styles.hint}>
          {picked ? 'You can change these any time in My diets.' : 'Pick at least one diet.'}
        </AppText>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.background,
  },
  content: {
    gap: spacing.section,
    paddingTop: 20,
    paddingHorizontal: spacing.gutter,
    paddingBottom: 28,
  },
  deleted: {
    gap: spacing.sm,
  },
  intro: {
    gap: spacing.md,
  },
  footer: {
    gap: spacing.sm,
    paddingTop: spacing.lg,
    paddingHorizontal: spacing.gutter,
    paddingBottom: spacing.md,
    backgroundColor: colors.background,
    borderTopWidth: 1,
    borderTopColor: colors.divider,
  },
  hint: {
    textAlign: 'center',
  },
});
