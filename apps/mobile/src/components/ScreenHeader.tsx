import { router } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import { minTouchTarget, spacing } from '../theme/tokens';
import { AppText } from './AppText';
import { Icon } from './Icon';

/** A screen's title with the back button the mockup gives every screen under the scan screen. */
export function ScreenHeader({
  title,
  backLabel = 'Back to scan',
}: {
  title: string;
  backLabel?: string;
}) {
  return (
    <View style={styles.header}>
      <Pressable
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
        accessibilityRole="button"
        accessibilityLabel={backLabel}
        style={styles.back}
      >
        <Icon name="back" size={22} />
      </Pressable>
      <AppText variant="screenTitle" accessibilityRole="header">
        {title}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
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
});
