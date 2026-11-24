import { CameraView, useCameraPermissions, type BarcodeType } from 'expo-camera';
import { useEffect, useEffectEvent, useState, type RefObject } from 'react';
import { ActivityIndicator, AppState, Linking, Pressable, StyleSheet, View } from 'react-native';

import { APP_NAME } from '../../app-name';
import {
  cameraAccess,
  cameraBlockCopy,
  type CameraBlock,
  type CameraMode,
} from '../../scan/camera-access';
import { camera, colors, radii, spacing } from '../../theme/tokens';
import { AppText } from '../AppText';

export type { CameraMode } from '../../scan/camera-access';

/** The barcodes on US grocery packages. */
const BARCODE_TYPES: BarcodeType[] = ['upc_a', 'upc_e', 'ean13', 'ean8'];

/**
 * A little zoom, so a barcode fills the frame from a distance the camera can focus at. An iPhone's
 * main camera can't focus closer than about 15 to 20 cm (Pro models are the farthest), and up close
 * the barcode just blurs. Apple recommends this for barcode scanners. expo-camera maps 0 to 1 onto
 * the lens's zoom range exponentially, so 0.15 is about 1.5x to 2x, depending on the iPhone.
 */
const SCAN_ZOOM = 0.15;

/** How long to wait for a barcode before suggesting the shopper moves back. */
const HINT_AFTER_MS = 5000;

export type ScanStatus =
  | { kind: 'scanning' }
  | { kind: 'looking'; code: string }
  | { kind: 'capturing' }
  /** `other`: a second way forward beside "Scan again", such as typing the list with no signal. */
  | { kind: 'error'; message: string; other?: { label: string; onPress: () => void } };

/**
 * The viewfinder from the mockup's scan screen: the live camera with the barcode frame, or the
 * taller ingredient-list frame, and what's happening under it. Asks for the camera the first time;
 * if the shopper said no, points them to Settings, and if the camera didn't start, offers to try
 * again. Either way it points to typing instead, just below.
 */
export function CameraBox({
  active,
  mode = 'barcode',
  status,
  cameraRef,
  onReadyChange,
  onScan,
  onRetry,
}: {
  /** False while another screen is on top, so the camera stops. */
  active: boolean;
  mode?: CameraMode;
  status: ScanStatus;
  /** For taking a photo of the ingredient list. */
  cameraRef?: RefObject<CameraView | null>;
  /**
   * True once the live camera can take a photo, and false again when it stops showing (no
   * permission, or it didn't start) or this box goes away.
   */
  onReadyChange?: (ready: boolean) => void;
  onScan: (code: string) => void;
  onRetry: () => void;
}) {
  const [permission, requestPermission, getPermission] = useCameraPermissions();
  const [failed, setFailed] = useState(false);
  const access = cameraAccess(permission);
  const blocked = access === 'ask' || access === 'settings';
  const showing = access === 'granted' && !failed;

  // The shopper may turn the camera on in Settings and come back, so read the permission again
  // each time the app returns to the front, until it's granted.
  useEffect(() => {
    if (!blocked) return;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void getPermission();
    });
    return () => subscription.remove();
  }, [blocked, getPermission]);

  // Turns the scan screen's shutter off whenever the live camera isn't showing. onCameraReady
  // turns it back on.
  const reportReady = useEffectEvent((ready: boolean) => onReadyChange?.(ready));
  useEffect(() => {
    if (!showing) reportReady(false);
  }, [showing]);
  useEffect(() => () => reportReady(false), []);

  if (access === 'checking') return <View style={styles.box} />;

  if (access === 'ask') {
    return <CameraMessage reason="ask" mode={mode} onPress={() => void requestPermission()} />;
  }
  if (access === 'settings') {
    return (
      <CameraMessage reason="settings" mode={mode} onPress={() => void Linking.openSettings()} />
    );
  }
  // The message takes the camera's place, so clearing the failure starts a new camera.
  if (failed) {
    return <CameraMessage reason="failed" mode={mode} onPress={() => setFailed(false)} />;
  }

  return (
    <View style={styles.box}>
      <CameraView
        ref={cameraRef}
        style={StyleSheet.absoluteFill}
        facing="back"
        active={active}
        zoom={SCAN_ZOOM}
        barcodeScannerSettings={{ barcodeTypes: BARCODE_TYPES }}
        // Off while photographing a label, so a barcode in view doesn't open a result.
        onBarcodeScanned={
          mode === 'barcode' && status.kind === 'scanning' ? (r) => onScan(r.data) : undefined
        }
        onCameraReady={() => onReadyChange?.(true)}
        onMountError={(error) => {
          console.warn('The camera didn’t start', error.message);
          setFailed(true);
        }}
        accessibilityLabel="Camera"
      />
      <View style={[StyleSheet.absoluteFill, styles.center]} pointerEvents="box-none">
        <Frame mode={mode} found={status.kind === 'looking' || status.kind === 'capturing'} />
        {/* Starts over each time the screen or the mode changes, so the hint waits again. */}
        <StatusLine
          key={`${mode}-${active ? 'active' : 'paused'}`}
          mode={mode}
          status={status}
          onRetry={onRetry}
        />
      </View>
    </View>
  );
}

/**
 * What the box shows instead of the camera: why it's off, and the one button that can turn it on.
 * Only a camera that didn't start is announced, since the other two are what the shopper sees when
 * the screen opens.
 */
function CameraMessage({
  reason,
  mode,
  onPress,
}: {
  reason: CameraBlock;
  mode: CameraMode;
  onPress: () => void;
}) {
  const { message, button } = cameraBlockCopy(reason, mode, APP_NAME);
  return (
    <View style={[styles.box, styles.center]}>
      <AppText
        variant="body"
        color={camera.text}
        style={styles.permissionText}
        accessibilityRole={reason === 'failed' ? 'alert' : undefined}
      >
        {message}
      </AppText>
      <Pressable onPress={onPress} accessibilityRole="button" style={styles.permissionButton}>
        <AppText variant="button" color={colors.onAccent}>
          {button}
        </AppText>
      </Pressable>
    </View>
  );
}

/**
 * The corner brackets around where the barcode goes, with the scan line across them, or, taller
 * and in the guide color, around where the ingredient list goes.
 */
function Frame({ mode, found }: { mode: CameraMode; found: boolean }) {
  const color = found || mode === 'label' ? camera.guide : camera.frame;
  return (
    <View style={[styles.frame, mode === 'label' && styles.labelFrame]} accessible={false}>
      <View style={[styles.corner, styles.topLeft, { borderColor: color }]} />
      <View style={[styles.corner, styles.topRight, { borderColor: color }]} />
      <View style={[styles.corner, styles.bottomLeft, { borderColor: color }]} />
      <View style={[styles.corner, styles.bottomRight, { borderColor: color }]} />
      {!found && mode === 'barcode' && <View style={styles.scanLine} />}
    </View>
  );
}

function StatusLine({
  mode,
  status,
  onRetry,
}: {
  mode: CameraMode;
  status: ScanStatus;
  onRetry: () => void;
}) {
  if (status.kind === 'capturing') {
    return (
      <View style={[styles.pill, styles.found]} accessibilityLiveRegion="polite">
        <ActivityIndicator size="small" color={camera.foundText} />
        <AppText variant="captionStrong" color={camera.foundText}>
          Taking the photo · hold still
        </AppText>
      </View>
    );
  }
  if (status.kind === 'looking') {
    return (
      <View style={[styles.pill, styles.found]} accessibilityLiveRegion="polite">
        <ActivityIndicator size="small" color={camera.foundText} />
        <AppText variant="captionStrong" color={camera.foundText}>
          Found {status.code} · looking it up
        </AppText>
      </View>
    );
  }
  if (status.kind === 'error') {
    return (
      <View style={styles.error}>
        <View style={[styles.pill, styles.scrim]}>
          <AppText variant="captionStrong" color={camera.text} accessibilityRole="alert">
            {status.message}
          </AppText>
        </View>
        <View style={styles.errorButtons}>
          <Pressable onPress={onRetry} accessibilityRole="button" style={styles.retry}>
            <AppText variant="buttonSmall" color={colors.text}>
              {mode === 'label' ? 'Try again' : 'Scan again'}
            </AppText>
          </Pressable>
          {status.other && (
            <Pressable
              onPress={status.other.onPress}
              accessibilityRole="button"
              style={styles.retry}
            >
              <AppText variant="buttonSmall" color={colors.text}>
                {status.other.label}
              </AppText>
            </Pressable>
          )}
        </View>
      </View>
    );
  }
  return <ScanningHint mode={mode} />;
}

/**
 * "Point at the barcode", and after a few seconds without a barcode, the likeliest fix: holding
 * the phone too close is what usually stops a scan. For a label, where to put the list.
 */
function ScanningHint({ mode }: { mode: CameraMode }) {
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), HINT_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);

  return (
    <View style={[styles.pill, styles.scrim]} accessibilityLiveRegion="polite">
      <AppText variant="listItem" color={camera.text}>
        {mode === 'label'
          ? 'Fit the ingredient list in the frame'
          : slow
            ? 'Blurry? Hold the phone farther away'
            : 'Point at the barcode'}
      </AppText>
    </View>
  );
}

const CORNER = 28;
const CORNER_WIDTH = 3;

const styles = StyleSheet.create({
  box: {
    height: 268,
    marginHorizontal: spacing.gutter,
    backgroundColor: camera.background,
    borderRadius: radii.camera,
    overflow: 'hidden',
  },
  center: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 18,
    padding: spacing.gutter,
  },
  permissionText: {
    textAlign: 'center',
  },
  permissionButton: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 18,
    backgroundColor: colors.accent,
    borderRadius: radii.button,
  },
  frame: {
    width: 250,
    height: 140,
  },
  labelFrame: {
    height: 190,
  },
  corner: {
    position: 'absolute',
    width: CORNER,
    height: CORNER,
  },
  topLeft: {
    left: 0,
    top: 0,
    borderLeftWidth: CORNER_WIDTH,
    borderTopWidth: CORNER_WIDTH,
    borderTopLeftRadius: 10,
  },
  topRight: {
    right: 0,
    top: 0,
    borderRightWidth: CORNER_WIDTH,
    borderTopWidth: CORNER_WIDTH,
    borderTopRightRadius: 10,
  },
  bottomLeft: {
    left: 0,
    bottom: 0,
    borderLeftWidth: CORNER_WIDTH,
    borderBottomWidth: CORNER_WIDTH,
    borderBottomLeftRadius: 10,
  },
  bottomRight: {
    right: 0,
    bottom: 0,
    borderRightWidth: CORNER_WIDTH,
    borderBottomWidth: CORNER_WIDTH,
    borderBottomRightRadius: 10,
  },
  scanLine: {
    position: 'absolute',
    left: 14,
    right: 14,
    top: 69,
    height: 2,
    borderRadius: 1,
    backgroundColor: camera.guide,
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.pill,
  },
  scrim: {
    backgroundColor: camera.scrim,
  },
  found: {
    backgroundColor: camera.foundBackground,
  },
  error: {
    alignItems: 'center',
    gap: spacing.md,
  },
  errorButtons: {
    flexDirection: 'row',
    gap: spacing.md,
  },
  retry: {
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: spacing.card,
    backgroundColor: colors.surface,
    borderRadius: radii.control,
  },
});
