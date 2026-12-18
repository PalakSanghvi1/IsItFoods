import { Image } from 'expo-image';
import { useEffect, useRef, type RefObject } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  type GestureResponderEvent,
  type ScrollViewInstance,
} from 'react-native';

import {
  DOUBLE_TAP_ZOOM,
  fitPhoto,
  PHOTO_BAR_HEIGHT,
  placeOf,
  placeRect,
  ZOOMED_IN,
  zoomRect,
  type PhotoPlace,
} from '../../label/photo-pane';
import type { LabelPhoto } from '../../label/read-label';
import { colors, radii, spacing } from '../../theme/tokens';
import { AppText } from '../AppText';
import { SecondaryButton } from '../controls';

/** Two taps this close together, in milliseconds, zoom in or back out. */
const DOUBLE_TAP_MS = 300;

/**
 * The label photo, as large as its area allows, which the shopper can pinch to zoom and drag to read
 * small print, or double-tap to zoom in where they tapped and out again. It's the iOS scroll view's
 * own zooming, so it needs no native module beyond React Native's.
 *
 * Give it a `key` that changes with its size: React Native sets the zoomed view's frame when its
 * content changes size, which goes wrong under a zoom, so a new size starts again, and zooms back to
 * where the shopper was looking, which `placeRef` keeps across sizes.
 */
export function ZoomablePhoto({
  photo,
  width,
  height,
  placeRef,
}: {
  photo: LabelPhoto;
  width: number;
  height: number;
  /** Where the shopper is looking, kept by the screen; null for the whole photo. */
  placeRef: RefObject<PhotoPlace | null>;
}) {
  const fit = fitPhoto(photo, width, height);
  const scroll = useRef<ScrollViewInstance>(null);
  const zoom = useRef(1);
  const lastTap = useRef(0);
  const restored = useRef(false);

  // Once, at this size: back to the same place, with the print the same size. The zoom comes after
  // the scroll view is on screen, since React Native carries out commands in order.
  useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    const rect = placeRect(fit, placeRef.current);
    if (rect) scroll.current?.scrollResponderZoomTo({ ...rect, animated: false });
  }, [fit, placeRef]);

  /** Zooms in around a point on the photo, or back out when it's zoomed in. */
  function toggleZoom(x: number, y: number) {
    const rect =
      zoom.current > ZOOMED_IN
        ? { x: 0, y: 0, width: fit.width, height: fit.height }
        : zoomRect(fit, x, y, DOUBLE_TAP_ZOOM);
    scroll.current?.scrollResponderZoomTo({ ...rect, animated: true });
  }

  function onTap(event: GestureResponderEvent) {
    const now = Date.now();
    if (now - lastTap.current > DOUBLE_TAP_MS) {
      lastTap.current = now;
      return;
    }
    lastTap.current = 0;
    // Where on the photo, in its own unzoomed points, which is what zooming takes.
    toggleZoom(event.nativeEvent.locationX, event.nativeEvent.locationY);
  }

  return (
    <View style={[styles.frame, { width, height }]}>
      <ScrollView
        ref={scroll}
        contentContainerStyle={{ width: fit.width, height: fit.height }}
        minimumZoomScale={1}
        maximumZoomScale={fit.maxZoom}
        centerContent
        bouncesZoom
        alwaysBounceVertical={false}
        alwaysBounceHorizontal={false}
        showsVerticalScrollIndicator={false}
        showsHorizontalScrollIndicator={false}
        // A tap on the status bar scrolls the list instead.
        scrollsToTop={false}
        scrollEventThrottle={32}
        onScroll={(event) => {
          const { contentOffset, layoutMeasurement, zoomScale = 1 } = event.nativeEvent;
          zoom.current = zoomScale;
          placeRef.current = placeOf(fit, {
            offsetX: contentOffset.x,
            offsetY: contentOffset.y,
            width: layoutMeasurement.width,
            height: layoutMeasurement.height,
            zoom: zoomScale,
          });
        }}
      >
        <Pressable
          onPress={onTap}
          accessibilityRole="image"
          accessibilityLabel="Your photo of the label"
          accessibilityHint="Double-tap to zoom in or out."
          accessibilityActions={[{ name: 'activate', label: 'Zoom in or out' }]}
          onAccessibilityAction={(event) => {
            if (event.nativeEvent.actionName === 'activate') {
              toggleZoom(fit.width / 2, fit.height / 2);
            }
          }}
          style={{ width: fit.width, height: fit.height }}
        >
          <Image
            source={photo.uri}
            style={styles.fill}
            contentFit="contain"
            // Keep every pixel of the photo, so zooming in stays sharp.
            allowDownscaling={false}
            accessible={false}
            pointerEvents="none"
          />
        </Pressable>
      </ScrollView>
    </View>
  );
}

/** Under the photo: how to zoom, and buttons to make the photo smaller or bigger. */
export function PhotoSizeBar({
  onSmaller,
  onBigger,
}: {
  /** Null when the photo can't get any smaller. */
  onSmaller: (() => void) | null;
  onBigger: (() => void) | null;
}) {
  return (
    <View style={styles.bar}>
      <AppText variant="caption" color={colors.textMuted} style={styles.hint}>
        Pinch or double-tap to zoom
      </AppText>
      <SecondaryButton
        label="Smaller"
        accessibilityLabel="Make the photo smaller"
        disabled={onSmaller === null}
        onPress={() => onSmaller?.()}
      />
      <SecondaryButton
        label="Bigger"
        accessibilityLabel="Make the photo bigger"
        disabled={onBigger === null}
        onPress={() => onBigger?.()}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  frame: {
    overflow: 'hidden',
    backgroundColor: colors.sunken,
    borderRadius: radii.card,
  },
  fill: {
    flex: 1,
  },
  bar: {
    height: PHOTO_BAR_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    // The buttons (a touch target tall) align to the top of what's left: this centres them.
    paddingVertical: spacing.xs,
  },
  hint: {
    flex: 1,
  },
});
