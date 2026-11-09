import { CameraView, useCameraPermissions, type BarcodeType } from 'expo-camera';
import { ActivityIndicator, Linking, Pressable, StyleSheet, View } from 'react-native';

import { camera, colors, radii, spacing } from '../../theme/tokens';
import { AppText } from '../AppText';

/** The barcodes on US grocery packages. */
const BARCODE_TYPES: BarcodeType[] = ['upc_a', 'upc_e', 'ean13', 'ean8'];

export type ScanStatus =
  { kind: 'scanning' } | { kind: 'looking'; code: string } | { kind: 'error'; message: string };

/**
 * The viewfinder from the mockup's scan screen: the live camera with the barcode frame, and what's
 * happening under it. Asks for the camera the first time; if the shopper said no, points them to
 * Settings.
 */
export function CameraBox({
  active,
  status,
  onScan,
  onRetry,
}: {
  /** False while another screen is on top, so the camera stops. */
  active: boolean;
  status: ScanStatus;
  onScan: (code: string) => void;
  onRetry: () => void;
}) {
  const [permission, requestPermission] = useCameraPermissions();

  if (!permission) return <View style={styles.box} />;

  if (!permission.granted) {
    return (
      <View style={[styles.box, styles.center]}>
        <AppText variant="body" color={camera.text} style={styles.permissionText}>
          {permission.canAskAgain
            ? 'Scan a barcode to check a product. The camera is only used while this screen is open.'
            : 'Camera access is off for [App name]. Turn it on in Settings to scan barcodes.'}
        </AppText>
        <Pressable
          onPress={() =>
            void (permission.canAskAgain ? requestPermission() : Linking.openSettings())
          }
          accessibilityRole="button"
          style={styles.permissionButton}
        >
          <AppText variant="button" color={colors.onAccent}>
            {permission.canAskAgain ? 'Allow the camera' : 'Open Settings'}
          </AppText>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.box}>
      <CameraView
        style={StyleSheet.absoluteFill}
        facing="back"
        active={active}
        barcodeScannerSettings={{ barcodeTypes: BARCODE_TYPES }}
        onBarcodeScanned={status.kind === 'scanning' ? (r) => onScan(r.data) : undefined}
        accessibilityLabel="Camera"
      />
      <View style={[StyleSheet.absoluteFill, styles.center]} pointerEvents="box-none">
        <Frame found={status.kind === 'looking'} />
        <StatusLine status={status} onRetry={onRetry} />
      </View>
    </View>
  );
}

/** The corner brackets around where the barcode goes, with the scan line across them. */
function Frame({ found }: { found: boolean }) {
  const color = found ? camera.guide : camera.frame;
  return (
    <View style={styles.frame} accessible={false}>
      <View style={[styles.corner, styles.topLeft, { borderColor: color }]} />
      <View style={[styles.corner, styles.topRight, { borderColor: color }]} />
      <View style={[styles.corner, styles.bottomLeft, { borderColor: color }]} />
      <View style={[styles.corner, styles.bottomRight, { borderColor: color }]} />
      {!found && <View style={styles.scanLine} />}
    </View>
  );
}

function StatusLine({ status, onRetry }: { status: ScanStatus; onRetry: () => void }) {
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
        <Pressable onPress={onRetry} accessibilityRole="button" style={styles.retry}>
          <AppText variant="buttonSmall" color={colors.text}>
            Scan again
          </AppText>
        </Pressable>
      </View>
    );
  }
  return (
    <View style={[styles.pill, styles.scrim]}>
      <AppText variant="listItem" color={camera.text}>
        Point at the barcode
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
  retry: {
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: spacing.card,
    backgroundColor: colors.surface,
    borderRadius: radii.control,
  },
});
