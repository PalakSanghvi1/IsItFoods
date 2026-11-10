import { knowledgeBase as kb } from '@isitfoods/engine';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Clipboard from 'expo-clipboard';
import { useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { isAvailable, recognizeText, type OcrResult } from '../../modules/label-ocr';
import { AppText } from '../components/AppText';
import { Card, PrimaryButton } from '../components/controls';
import { ScreenHeader } from '../components/ScreenHeader';
import { checkList, ingredientSection } from '../ocr/label-text';
import { camera, colors, radii, spacing, verdictTones } from '../theme/tokens';

interface Reading {
  accurate: OcrResult;
  fast: OcrResult;
}

/**
 * A test screen for reading labels on the phone with Apple Vision (build plan step 4.5). It takes
 * a photo, reads it in Vision's accurate and fast modes, and shows what it read. Only reachable
 * from My diets in development; step 4.6 builds the real label flow.
 */
export default function OcrTestScreen() {
  const [permission, requestPermission] = useCameraPermissions();
  const cameraRef = useRef<CameraView>(null);
  const [reading, setReading] = useState<Reading | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  async function read() {
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      const photo = await cameraRef.current?.takePictureAsync({ quality: 1 });
      if (!photo) throw new Error('The camera didn’t take a photo');
      const accurate = await recognizeText(photo.uri);
      const fast = await recognizeText(photo.uri, { fast: true });
      setReading({ accurate, fast });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'left', 'right']}>
      <ScreenHeader title="Test label reading" backLabel="Back to My diets" />
      <ScrollView contentContainerStyle={styles.content}>
        {!isAvailable ? (
          <Card style={styles.gap}>
            <AppText variant="cardTitle">Needs the development build</AppText>
            <AppText variant="bodySmall" color={colors.textBody}>
              Reading labels uses Apple Vision through a native module that Expo Go doesn’t include.
              Open this screen in the development build of the app.
            </AppText>
          </Card>
        ) : !permission?.granted ? (
          <PrimaryButton label="Allow the camera" onPress={() => void requestPermission()} />
        ) : (
          <>
            <View style={styles.camera}>
              <CameraView ref={cameraRef} style={StyleSheet.absoluteFill} facing="back" />
              <View style={styles.hint} pointerEvents="none">
                <AppText variant="captionStrong" color={camera.text}>
                  Fill the frame with the ingredient list
                </AppText>
              </View>
            </View>
            <PrimaryButton
              label={busy ? 'Reading…' : 'Read the label'}
              disabled={busy}
              onPress={() => void read()}
            />
          </>
        )}

        {error !== null && (
          <AppText variant="captionStrong" color={verdictTones.no.text} accessibilityRole="alert">
            {error}
          </AppText>
        )}

        {reading && (
          <Results
            reading={reading}
            copied={copied}
            onCopy={() => {
              const text = reading.accurate.lines.map((l) => l.text).join('\n');
              void Clipboard.setStringAsync(text).then(() => setCopied(true));
            }}
          />
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function Results({
  reading,
  copied,
  onCopy,
}: {
  reading: Reading;
  copied: boolean;
  onCopy: () => void;
}) {
  const { accurate, fast } = reading;
  const lines = accurate.lines.map((l) => l.text);
  const section = ingredientSection(lines);
  const check = section ? checkList(section, kb) : null;
  const confidence =
    accurate.lines.length > 0
      ? accurate.lines.reduce((sum, l) => sum + l.confidence, 0) / accurate.lines.length
      : 0;

  return (
    <>
      <Card style={styles.gap}>
        <AppText variant="heading">How it went</AppText>
        <AppText variant="bodySmall" color={colors.textBody}>
          Accurate: {Math.round(accurate.durationMs)} ms, {accurate.lines.length} lines, average
          confidence {confidence.toFixed(2)}
        </AppText>
        <AppText variant="bodySmall" color={colors.textBody}>
          Fast: {Math.round(fast.durationMs)} ms, {fast.lines.length} lines
        </AppText>
        <AppText variant="caption" color={colors.textMuted}>
          Photo {Math.round(accurate.width)} × {Math.round(accurate.height)}
        </AppText>
      </Card>

      <Card style={styles.gap}>
        <AppText variant="heading">Ingredient list</AppText>
        {section && check ? (
          <>
            <AppText variant="label" color={colors.textBody} selectable>
              {section}
            </AppText>
            <AppText variant="bodySmall" color={colors.textBody}>
              {check.ingredients} ingredients,{' '}
              {check.unrecognized.length === 0
                ? 'all recognized'
                : `${check.unrecognized.length} not recognized: ${check.unrecognized.join(', ')}`}
            </AppText>
          </>
        ) : (
          <AppText variant="bodySmall" color={colors.textBody}>
            No “Ingredients” heading in what Vision read.
          </AppText>
        )}
      </Card>

      <Card style={styles.gap}>
        <AppText variant="heading">Everything Vision read</AppText>
        <AppText variant="label" color={colors.textBody} selectable>
          {lines.join('\n')}
        </AppText>
        <Pressable onPress={onCopy} accessibilityRole="button" style={styles.copy}>
          <AppText variant="buttonSmall">{copied ? 'Copied' : 'Copy text'}</AppText>
        </Pressable>
      </Card>
    </>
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
  gap: {
    gap: spacing.md,
  },
  camera: {
    height: 380,
    backgroundColor: camera.background,
    borderRadius: radii.camera,
    overflow: 'hidden',
  },
  hint: {
    position: 'absolute',
    bottom: spacing.lg,
    alignSelf: 'center',
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.lg,
    backgroundColor: camera.scrim,
    borderRadius: radii.pill,
  },
  copy: {
    alignSelf: 'flex-start',
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: spacing.card,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
});
