import { printedBarcode } from '@isitfoods/engine';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';
import { ActivityIndicator, Linking, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppText } from '../../../components/AppText';
import { Card, PrimaryButton, SecondaryButton } from '../../../components/controls';
import {
  PhotographLabelButton,
  ProductCard,
  TypeListLink,
} from '../../../components/result/sections';
import { Verdicts } from '../../../components/result/Verdicts';
import { ScreenHeader } from '../../../components/ScreenHeader';
import { CHECK_PACKAGE_NOTE } from '../../../result/check-package';
import type { ProductLookup } from '../../../scan/lookup';
import { isNoConnection, lookupErrorMessage, savedCopyNote } from '../../../scan/messages';
import { photoCredit, PHOTO_LICENSE_URL } from '../../../scan/photo';
import { displayName, productName, ruleProduct } from '../../../scan/product';
import { useScans } from '../../../scan/ScansProvider';
import { colors, minTouchTarget, spacing } from '../../../theme/tokens';

/** A scanned product's result, from the mockup: a tab per diet, the verdict, why, and the list. */
export default function ResultScreen() {
  const { barcode } = useLocalSearchParams<{ barcode: string }>();
  const { lookups, recent, statuses, refresh } = useScans();
  const lookup = lookups[barcode] ?? recent.find((s) => s.lookup.barcode === barcode)?.lookup;
  const status = statuses[barcode];
  const retry = () => refresh(barcode, { force: true });

  // A recent scan opens from its saved copy; look it up again for a newer list.
  useEffect(() => {
    refresh(barcode);
  }, [barcode, refresh]);

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'left', 'right']}>
      <ScreenHeader title="Result" />
      <ScrollView contentContainerStyle={styles.content}>
        {lookup && status?.kind === 'failed' && (
          <SavedCopyNote error={status.error} onRetry={retry} />
        )}
        {!lookup ? (
          status?.kind === 'failed' ? (
            <LookupFailed barcode={barcode} error={status.error} onRetry={retry} />
          ) : status?.kind === 'invalid' ? (
            <Card style={styles.gap}>
              <AppText variant="cardTitle">That isn’t a product barcode</AppText>
              <AppText variant="bodySmall" color={colors.textBody}>
                Go back and scan the barcode on the package again.
              </AppText>
            </Card>
          ) : (
            <ActivityIndicator style={styles.loading} color={colors.textMuted} />
          )
        ) : lookup.found && lookup.product ? (
          <Found lookup={lookup} />
        ) : (
          <Card style={styles.gap}>
            <AppText variant="cardTitle">We don’t have this product yet</AppText>
            <AppText variant="bodySmall" color={colors.textBody}>
              Barcode {printedBarcode(lookup.barcode)} isn’t in our data. Photograph its ingredient
              list to check it, and save it for the next shopper too.
            </AppText>
            <PhotographLabelButton barcode={lookup.barcode} />
            <TypeListLink barcode={lookup.barcode} />
          </Card>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

/**
 * Above a result opened from the copy saved on the phone, because looking it up again failed: why,
 * and "Try again". The list's own source and date are on the product card below.
 */
function SavedCopyNote({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { title, detail } = savedCopyNote(error);
  return (
    <Card style={styles.gap}>
      <View accessibilityRole="alert" style={styles.noteText}>
        <AppText variant="cardTitle">{title}</AppText>
        <AppText variant="bodySmall" color={colors.textBody}>
          {detail}
        </AppText>
      </View>
      <SecondaryButton label="Try again" onPress={onRetry} />
    </Card>
  );
}

/** A product that couldn't be looked up, with nothing saved on the phone to show instead. */
function LookupFailed({
  barcode,
  error,
  onRetry,
}: {
  barcode: string;
  error: unknown;
  onRetry: () => void;
}) {
  const noConnection = isNoConnection(error);
  return (
    <Card style={styles.gap}>
      <View accessibilityRole="alert" style={styles.noteText}>
        <AppText variant="cardTitle">
          {noConnection ? 'No connection' : 'Couldn’t look this up'}
        </AppText>
        <AppText variant="bodySmall" color={colors.textBody}>
          {noConnection
            ? `Barcode ${printedBarcode(barcode)} needs a connection to look up. Check your signal and try again, or type the ingredient list to check it on your phone.`
            : lookupErrorMessage(error)}
        </AppText>
      </View>
      <PrimaryButton label="Try again" onPress={onRetry} />
      <TypeListLink barcode={barcode} />
    </Card>
  );
}

function Found({ lookup }: { lookup: ProductLookup }) {
  return (
    <>
      <ProductCard lookup={lookup} />
      {lookup.ingredients ? (
        <Verdicts
          text={lookup.ingredients.text}
          productName={productName(lookup.product!.name, lookup.product!.brand)}
          brand={lookup.product!.brand ? displayName(lookup.product!.brand) : 'the maker'}
          barcode={lookup.barcode}
          product={ruleProduct(lookup.barcode, lookup.product)}
        />
      ) : (
        <Card style={styles.gap}>
          <AppText variant="cardTitle">We don’t have this product’s ingredients yet</AppText>
          <AppText variant="bodySmall" color={colors.textBody}>
            Without an ingredient list there’s nothing to check it against. Photograph the list on
            the package to check it, and save it for the next shopper too.
          </AppText>
          <PhotographLabelButton barcode={lookup.barcode} />
          <TypeListLink barcode={lookup.barcode} />
        </Card>
      )}
      {lookup.attribution && (
        <AppText variant="fine" color={colors.textMuted}>
          {lookup.attribution.text}{' '}
          <AppText
            variant="fine"
            color={colors.accent}
            accessibilityRole="link"
            onPress={() => void Linking.openURL(lookup.attribution!.url)}
          >
            See it on Open Food Facts
          </AppText>
        </AppText>
      )}
      {lookup.photo !== null && (
        <AppText
          variant="fine"
          color={colors.textMuted}
          accessibilityRole="link"
          onPress={() => void Linking.openURL(PHOTO_LICENSE_URL)}
        >
          {photoCredit(1)}
        </AppText>
      )}
      {lookup.ingredients && (
        <View style={styles.suggest}>
          <AppText variant="bodySmall" color={colors.textMuted}>
            Something look wrong?
          </AppText>
          <Pressable
            onPress={() =>
              router.push({
                pathname: '/correction/[barcode]',
                params: { barcode: lookup.barcode },
              })
            }
            accessibilityRole="link"
            style={styles.suggestLink}
          >
            <AppText variant="buttonSmall" color={colors.accent}>
              Suggest a correction
            </AppText>
          </Pressable>
        </View>
      )}
      <AppText variant="fine" color={colors.textMuted}>
        {CHECK_PACKAGE_NOTE}
      </AppText>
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
  loading: {
    marginTop: 40,
  },
  gap: {
    gap: spacing.md,
  },
  noteText: {
    gap: spacing.xs,
  },
  suggest: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  suggestLink: {
    minHeight: minTouchTarget,
    justifyContent: 'center',
  },
});
