/**
 * Whether the scan screen can show the live camera, and what the camera box says when it can't:
 * before the shopper has been asked, after they said no, or when the camera didn't start. Plain
 * TypeScript with no React Native imports, so the tests run it in Node.
 */

/** What the camera is for: reading barcodes, or photographing an ingredient list. */
export type CameraMode = 'barcode' | 'label';

/**
 * Where camera permission stands: still being checked, not asked yet (or askable again), turned
 * off so only Settings can turn it back on, or granted.
 */
export type CameraAccess = 'checking' | 'ask' | 'settings' | 'granted';

/** Why the camera box shows a message instead of the live camera. */
export type CameraBlock = 'ask' | 'settings' | 'failed';

/** The permission as expo-camera reports it, or null while it's still being checked. */
export function cameraAccess(
  permission: { granted: boolean; canAskAgain: boolean } | null,
): CameraAccess {
  if (!permission) return 'checking';
  if (permission.granted) return 'granted';
  return permission.canAskAgain ? 'ask' : 'settings';
}

/**
 * What the camera box says when the live camera isn't showing, and what its button says. With the
 * camera off, it points to the other way in on the same screen: typing the product's name when
 * scanning barcodes, or typing the list when photographing labels.
 */
export function cameraBlockCopy(
  reason: CameraBlock,
  mode: CameraMode,
  appName: string,
): { message: string; button: string } {
  switch (reason) {
    case 'ask':
      return {
        message:
          'Scan a barcode or photograph the ingredients to check a product. The camera is only used while this screen is open.',
        button: 'Allow the camera',
      };
    case 'settings':
      return {
        message:
          mode === 'label'
            ? `Camera access is off for ${appName}. Turn it on in Settings to photograph labels, or type the list below.`
            : `Camera access is off for ${appName}. Turn it on in Settings to scan barcodes, or type the product’s name below.`,
        button: 'Open Settings',
      };
    case 'failed':
      return {
        message:
          mode === 'label'
            ? 'The camera didn’t start. Try again, or type the list below.'
            : 'The camera didn’t start. Try again, or type the product’s name below.',
        button: 'Try again',
      };
  }
}
