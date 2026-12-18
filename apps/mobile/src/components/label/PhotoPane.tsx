import { Image } from 'expo-image';
import { useEffect, useRef, type RefObject } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  type GestureResponderEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance,
} from 'react-native';

import {
  DOUBLE_TAP_ZOOM,
  fitPhoto,
  PHOTO_BAR_HEIGHT,
  placeOf,
  placeRect,
  sameZoom,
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
  // The zoom the photo is being taken back to. Until it gets there, or the shopper moves it, what
  // shows isn't their place, so it isn't kept.
  const restoring = useRef<number | null>(null);

  // Once, at this size: back to the same place, with the print the same size. The zoom comes after
  // the scroll view is on screen, since React Native carries out commands in order.
  useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    const rect = placeRect(fit, placeRef.current);
    if (!rect) return;
    restoring.current = fit.width / rect.width;
    // Zoomed from here on: the scroll event that would say so can be dropped, coming so soon after
    // the ones from drawing the photo.
    zoom.current = restoring.current;
    // React Native 0.88 animates unless `animated` is false as the second argument too: it ignores
    // the one in the rect, and warns about the second one alone.
    scroll.current?.scrollResponderZoomTo({ ...rect, animated: false }, false);
  }, [fit, placeRef]);

  /** Notes how far the photo is zoomed, and where the shopper is looking. */
  function track(event: NativeSyntheticEvent<NativeScrollEvent>) {
    const { contentOffset, layoutMeasurement, zoomScale = 1 } = event.nativeEvent;
    if (restoring.current !== null) {
      if (!sameZoom(zoomScale, restoring.current)) return;
      restoring.current = null;
    }
    zoom.current = zoomScale;
    placeRef.current = placeOf(fit, {
      offsetX: contentOffset.x,
      offsetY: contentOffset.y,
      width: layoutMeasurement.width,
      height: layoutMeasurement.height,
      zoom: zoomScale,
    });
  }

  /** Zooms in around a point on the photo, or back out when it's zoomed in. */
  function toggleZoom(x: number, y: number) {
    restoring.current = null;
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
        // Touching the photo while typing keeps the keyboard up, so the shopper can zoom to compare.
        keyboardShouldPersistTaps="always"
        scrollEventThrottle={32}
        onScroll={track}
        // The last scroll event can be dropped, so the ends of a drag or pinch count too.
        onScrollEndDrag={track}
        onMomentumScrollEnd={track}
        // The shopper moved it: what shows is their place now. React Native reports the start of a
        // pinch as the start of a drag, and its end as the end of one.
        onScrollBeginDrag={() => {
          restoring.current = null;
        }}
      >
        <Pressable
          onPress={onTap}
          accessibilityRole="image"
          accessibilityLabel="Your photo of the label"
          accessibilityHint="Double-tap to zoom in or out."
          // VoiceOver's double-tap: it doesn't reach onPress as two taps.
          onAccessibilityTap={() => toggleZoom(fit.width / 2, fit.height / 2)}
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
