import { Link } from 'expo-router';
import { Pressable, ScrollView, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppText } from '../components/AppText';
import { MyDiets } from '../components/my-diets/MyDiets';
import { ScreenHeader } from '../components/ScreenHeader';
import { colors, minTouchTarget, spacing } from '../theme/tokens';

/** My diets: which diets to check, their presets and settings, and the shopper's overrides. */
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
        <AppText variant="fine" color={colors.textMuted} style={styles.saved}>
          Saved on this phone
        </AppText>
        {/* The label-reading test from step 4.5, in development only. */}
        {__DEV__ && (
          <Link href="/ocr-test" asChild>
            <Pressable accessibilityRole="link" style={styles.devLink}>
              <AppText variant="bodySmall" color={colors.accent}>
                Test label reading (development)
              </AppText>
            </Pressable>
          </Link>
        )}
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
  saved: {
    textAlign: 'center',
  },
  devLink: {
    minHeight: minTouchTarget,
    alignSelf: 'center',
    justifyContent: 'center',
  },
});
