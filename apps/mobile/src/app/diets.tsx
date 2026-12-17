import { router } from 'expo-router';
import { ScrollView, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppText } from '../components/AppText';
import { Card, SecondaryButton } from '../components/controls';
import { ReleaseTimingCard } from '../components/dev/ReleaseTimingCard';
import { MyDiets } from '../components/my-diets/MyDiets';
import { ScreenHeader } from '../components/ScreenHeader';
import { colors, spacing } from '../theme/tokens';

/**
 * My diets: which diets to check, their presets and settings, the shopper's overrides, and the way
 * to Privacy.
 */
export default function DietsScreen() {
  return (
    <SafeAreaView style={styles.screen} edges={['top', 'left', 'right']}>
      <ScreenHeader title="My diets" />
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        automaticallyAdjustKeyboardInsets
      >
        <MyDiets />
        <Card style={styles.privacy}>
          <AppText variant="cardTitle" accessibilityRole="header">
            Privacy
          </AppText>
          <AppText variant="bodySmall" color={colors.textBody}>
            What Claude may read, what stays on this phone, and what we have from you.
          </AppText>
          <SecondaryButton label="Open Privacy" onPress={() => router.push('/privacy')} />
        </Card>
        <AppText variant="fine" color={colors.textMuted} style={styles.saved}>
          Saved on this phone
        </AppText>
        {__DEV__ && <ReleaseTimingCard />}
      </ScrollView>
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
    paddingTop: spacing.xs,
    paddingHorizontal: spacing.gutter,
    paddingBottom: 28,
  },
  privacy: {
    gap: spacing.md,
  },
  saved: {
    textAlign: 'center',
  },
});
