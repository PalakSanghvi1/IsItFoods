import { Image } from 'expo-image';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { photoUrl } from '../scan/photo';
import { colors } from '../theme/tokens';

/**
 * A product's front-of-package photo from Open Food Facts, in a portrait tile, as in the mockup's
 * "Is this the one?" list. Without a photo, or when it can't load, the tile stays empty, or isn't
 * shown at all when `hideEmpty` is set. Decorative: the product's name is always beside it.
 */
export function ProductPhoto({
  photo,
  width,
  height,
  radius,
  hideEmpty = false,
}: {
  photo: string | null;
  width: number;
  height: number;
  radius: number;
  hideEmpty?: boolean;
}) {
  // The photo that failed, so a list that reuses this tile for another product tries again.
  const [failed, setFailed] = useState<string | null>(null);
  const shown = photo !== null && photo !== failed ? photo : null;
  if (shown === null && hideEmpty) return null;

  return (
    <View
      style={[
        styles.tile,
        { width, height, borderRadius: radius },
        shown !== null && styles.withPhoto,
      ]}
      accessible={false}
      importantForAccessibility="no-hide-descendants"
    >
      {shown !== null && (
        <Image
          source={photoUrl(shown, Math.max(width, height) > 64 ? 'large' : 'small')}
          style={styles.image}
          contentFit="contain"
          transition={150}
          recyclingKey={shown}
          onError={() => setFailed(shown)}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  tile: {
    flexShrink: 0,
    overflow: 'hidden',
    backgroundColor: colors.sunken,
  },
  withPhoto: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  image: {
    flex: 1,
  },
});
