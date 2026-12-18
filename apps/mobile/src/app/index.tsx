import { normalizeBarcode, printedBarcode } from '@isitfoods/engine';
import type { CameraView } from 'expo-camera';
import { Link, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { APP_NAME } from '../app-name';
import { AppText } from '../components/AppText';
import { SegmentedControl } from '../components/controls';
import { Icon } from '../components/Icon';
import { CameraBox, type CameraMode, type ScanStatus } from '../components/scan/CameraBox';
import { RecentScans } from '../components/scan/RecentScans';
import { dietName, enabledDiets } from '../diets/preferences';
import { usePreferences } from '../diets/PreferencesProvider';
import { useKnowledge } from '../knowledge/KnowledgeProvider';
import { keepPhoto } from '../label/photo-store';
import { takeLabelPhoto } from '../label/take-photo';
import { useStartOver } from '../privacy/StartOverProvider';
import { isNoConnection, lookupErrorMessage } from '../scan/messages';
import { productName } from '../scan/product';
import { useScans } from '../scan/ScansProvider';
import { colors, minTouchTarget, radii, spacing } from '../theme/tokens';

const MODES: { value: CameraMode; label: string }[] = [
  { value: 'barcode', label: 'Barcode' },
  { value: 'label', label: 'Ingredients' },
];

/** The shutter button, from the mockup. */
const SHUTTER = 68;

/**
 * The scan screen, from the mockup: point the camera at a barcode and the result opens, or switch
 * to Ingredients and photograph the ingredient list (build plan step 4.6). A result's "Check the
 * label" opens it in Ingredients mode for that product, so the photo is saved for its barcode.
 */
export default function ScanScreen() {
  const { prefs } = usePreferences();
  const { kb } = useKnowledge();
  const { lookUp, lookups, saved } = useScans();
  const { watch } = useStartOver();
  const params = useLocalSearchParams<{ mode?: string; barcode?: string; at?: string }>();
  const [focused, setFocused] = useState(true);
  const [mode, setMode] = useState<CameraMode>('barcode');
  // The product whose label is being photographed, when there is one.
  const [forBarcode, setForBarcode] = useState<string | null>(null);
  const [status, setStatus] = useState<ScanStatus>({ kind: 'scanning' });
  const [ready, setReady] = useState(false);
  const camera = useRef<CameraView | null>(null);
  // The scanner reports the same barcode many times a second: handle the first one only.
  const busy = useRef(false);
  // Counts lookups. Switching modes, or coming back to the screen, starts a new count, so a lookup
  // still under way from before doesn't open a result or show an error when it finishes.
  const scans = useRef(0);

  // Opened from "Check the label": photograph that product's ingredient list. Each tap sends a new
  // `at`, so it switches to Ingredients again even for the same product.
  const request = params.mode === 'label' ? `${params.barcode ?? ''}@${params.at ?? ''}` : null;
  const [handled, setHandled] = useState<string | null>(null);
  if (request !== handled) {
    setHandled(request);
    if (request !== null) {
      setMode('label');
      setForBarcode(params.barcode ? (normalizeBarcode(params.barcode) ?? null) : null);
      setStatus({ kind: 'scanning' });
    }
  }

  function changeMode(next: CameraMode) {
    if (next === mode) return;
    setMode(next);
    setForBarcode(null);
    setStatus({ kind: 'scanning' });
    busy.current = false;
    scans.current++;
  }

  async function capture() {
    if (!camera.current || !ready || status.kind === 'capturing') return;
    setStatus({ kind: 'capturing' });
    try {
      const photo = await takeLabelPhoto(camera.current);
      setStatus({ kind: 'scanning' });
      router.push({
        pathname: '/label',
        params: { photo: keepPhoto(photo), ...(forBarcode ? { barcode: forBarcode } : {}) },
      });
    } catch {
      setStatus({ kind: 'error', message: 'Couldn’t take the photo. Try again.' });
    }
  }

  /** Type or paste the list, which the phone checks without a connection. */
  function typeList(barcode: string | null) {
    router.push({ pathname: '/label', params: { mode: 'type', ...(barcode ? { barcode } : {}) } });
  }

  const forProduct = forBarcode ? lookups[forBarcode]?.product : undefined;

  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      setStatus({ kind: 'scanning' });
      busy.current = false;
      scans.current++;
      return () => setFocused(false);
    }, []),
  );

  async function handleScan(code: string) {
    const barcode = normalizeBarcode(code);
    // Not a product barcode, or already looking one up.
    if (!barcode || busy.current) return;
    busy.current = true;
    const scan = ++scans.current;
    // A lookup that answers after "Delete my data" opens nothing over the first-run screen.
    const notStartedOver = watch();
    setStatus({ kind: 'looking', code });
    try {
      await lookUp(code);
      if (scan === scans.current && notStartedOver()) router.push(`/result/${barcode}`);
    } catch (error) {
      if (scan !== scans.current || !notStartedOver()) return;
      const noConnection = isNoConnection(error);
      // Without a connection, a product the phone already has opens from that copy, and the
      // result says so. busy stays set until the screen is back in front, as after a lookup.
      if (noConnection && saved(barcode)) {
        router.push(`/result/${barcode}`);
        return;
      }
      setStatus({
        kind: 'error',
        message: lookupErrorMessage(error),
        ...(noConnection && {
          other: { label: 'Type the list', onPress: () => typeList(barcode) },
        }),
      });
      busy.current = false;
    }
  }

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'left', 'right']}>
      <View style={styles.header}>
        <AppText variant="screenTitle" accessibilityRole="header">
          {APP_NAME}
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
        {mode === 'label' && forBarcode && (
          <AppText variant="bodySmall" color={colors.textMuted} style={styles.forProduct}>
            {forProduct?.name
              ? `Photographing the ingredients of ${productName(forProduct.name, forProduct.brand)}`
              : `Photographing the ingredients for barcode ${printedBarcode(forBarcode)}`}
          </AppText>
        )}
        <CameraBox
          active={focused}
          mode={mode}
          status={status}
          cameraRef={camera}
          onReadyChange={setReady}
          onScan={(code) => void handleScan(code)}
          onRetry={() => setStatus({ kind: 'scanning' })}
        />
        <View style={styles.modes}>
          <SegmentedControl options={MODES} value={mode} onChange={changeMode} />
        </View>
        {mode === 'label' && (
          <View style={styles.shutterRow}>
            <Pressable
              onPress={() => void capture()}
              // The camera has to be on and ready, which it isn't while asking for permission.
              disabled={!ready || status.kind === 'capturing'}
              accessibilityRole="button"
              accessibilityLabel="Take a photo of the ingredient list"
              accessibilityState={{ disabled: !ready, busy: status.kind === 'capturing' }}
              style={({ pressed }) => [
                styles.shutter,
                pressed && styles.shutterPressed,
                !ready && styles.shutterDisabled,
              ]}
            >
              <Icon name="capture" size={28} color={colors.onAccent} />
            </Pressable>
          </View>
        )}
        {mode === 'label' ? (
          <Pressable
            onPress={() => typeList(forBarcode)}
            accessibilityRole="link"
            style={styles.typeLink}
          >
            <AppText variant="listItem" color={colors.accent}>
              Type the list instead
            </AppText>
          </Pressable>
        ) : (
          <Link href="/search" asChild>
            <Pressable accessibilityRole="link" style={styles.typeLink}>
              <AppText variant="listItem" color={colors.accent}>
                Type a name instead
              </AppText>
            </Pressable>
          </Link>
        )}
        {/* Where the lookup lives was the owner's call (2026-11-22): here, in both modes. */}
        <Link href="/ingredient" asChild>
          <Pressable accessibilityRole="link" style={styles.lookupLink}>
            <AppText variant="listItem" color={colors.accent}>
              Look up an ingredient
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
  forProduct: {
    paddingHorizontal: spacing.gutter,
    paddingBottom: spacing.md,
  },
  modes: {
    marginTop: 14,
    paddingHorizontal: spacing.gutter,
  },
  shutterRow: {
    alignItems: 'center',
    paddingTop: spacing.lg,
  },
  shutter: {
    width: SHUTTER,
    height: SHUTTER,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accent,
    borderWidth: 5,
    borderColor: colors.accentHalo,
    borderRadius: SHUTTER / 2,
  },
  shutterPressed: {
    backgroundColor: colors.accentPressed,
  },
  shutterDisabled: {
    opacity: 0.5,
  },
  typeLink: {
    minHeight: minTouchTarget,
    alignSelf: 'center',
    justifyContent: 'center',
    marginTop: spacing.md,
    paddingHorizontal: spacing.lg,
  },
  lookupLink: {
    minHeight: minTouchTarget,
    alignSelf: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
  },
  recent: {
    marginTop: spacing.md,
    paddingHorizontal: spacing.gutter,
  },
});
