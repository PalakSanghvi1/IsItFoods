import { knowledgeBase as kb, normalizeBarcode } from '@isitfoods/engine';
import { Link, router, useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppText } from '../components/AppText';
import { Icon } from '../components/Icon';
import { CameraBox, type ScanStatus } from '../components/scan/CameraBox';
import { RecentScans } from '../components/scan/RecentScans';
import { dietName, enabledDiets } from '../diets/preferences';
import { usePreferences } from '../diets/PreferencesProvider';
import { lookupErrorMessage } from '../scan/messages';
import { useScans } from '../scan/ScansProvider';
import { colors, minTouchTarget, radii, spacing } from '../theme/tokens';

/** The scan screen, from the mockup: point the camera at a barcode and the result opens. */
export default function ScanScreen() {
  const { prefs } = usePreferences();
  const { lookUp } = useScans();
  const [focused, setFocused] = useState(true);
  const [status, setStatus] = useState<ScanStatus>({ kind: 'scanning' });
  // The scanner reports the same barcode many times a second: handle the first one only.
  const busy = useRef(false);

  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      setStatus({ kind: 'scanning' });
      busy.current = false;
      return () => setFocused(false);
    }, []),
  );

  async function handleScan(code: string) {
    const barcode = normalizeBarcode(code);
    // Not a product barcode, or already looking one up.
    if (!barcode || busy.current) return;
    busy.current = true;
    setStatus({ kind: 'looking', code });
    try {
      await lookUp(code);
      router.push(`/result/${barcode}`);
    } catch (error) {
      setStatus({ kind: 'error', message: lookupErrorMessage(error) });
      busy.current = false;
    }
  }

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
      <ScrollView contentContainerStyle={styles.content}>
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
        <CameraBox
          active={focused}
          status={status}
          onScan={(code) => void handleScan(code)}
          onRetry={() => setStatus({ kind: 'scanning' })}
        />
        <Link href="/type-barcode" asChild>
          <Pressable accessibilityRole="link" style={styles.typeLink}>
            <AppText variant="listItem" color={colors.accent}>
              Type the barcode instead
            </AppText>
          </Pressable>
        </Link>
        <View style={styles.recent}>
          <RecentScans />
        </View>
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
  content: {
    paddingBottom: 28,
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
  typeLink: {
    minHeight: minTouchTarget,
    alignSelf: 'center',
    justifyContent: 'center',
    marginTop: spacing.md,
    paddingHorizontal: spacing.lg,
  },
  recent: {
    marginTop: spacing.md,
    paddingHorizontal: spacing.gutter,
  },
});
