import { router } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppText } from '../components/AppText';
import { Icon } from '../components/Icon';
import { MyDiets } from '../components/my-diets/MyDiets';
import { colors, minTouchTarget, spacing } from '../theme/tokens';

/** My diets: which diets to check, their presets and settings, and the shopper's overrides. */
export default function DietsScreen() {
  return (
    <SafeAreaView style={styles.screen} edges={['top', 'left', 'right']}>
      <View style={styles.header}>
        <Pressable
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
          accessibilityRole="button"
          accessibilityLabel="Back to scan"
          style={styles.back}
        >
          <Icon name="back" size={22} />
        </Pressable>
        <AppText variant="screenTitle" accessibilityRole="header">
          My diets
        </AppText>
      </View>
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
    gap: spacing.md,
    paddingTop: 16,
    paddingBottom: spacing.xs,
    paddingHorizontal: spacing.lg,
  },
  back: {
    width: minTouchTarget,
    height: minTouchTarget,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: minTouchTarget / 2,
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
});
