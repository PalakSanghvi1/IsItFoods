import { useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';
import { ActivityIndicator, Linking, ScrollView, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppText } from '../../../components/AppText';
import { Card } from '../../../components/controls';
import { PhotographLabelButton, ProductCard } from '../../../components/result/sections';
import { Verdicts } from '../../../components/result/Verdicts';
import { ScreenHeader } from '../../../components/ScreenHeader';
import type { ProductLookup } from '../../../scan/lookup';
import { photoCredit, PHOTO_LICENSE_URL } from '../../../scan/photo';
import { displayName, printedBarcode, productName } from '../../../scan/product';
import { useScans } from '../../../scan/ScansProvider';
import { colors, spacing } from '../../../theme/tokens';

/** A scanned product's result, from the mockup: a tab per diet, the verdict, why, and the list. */
export default function ResultScreen() {
  const { barcode } = useLocalSearchParams<{ barcode: string }>();
  const { lookups, recent, refresh } = useScans();
  const lookup = lookups[barcode] ?? recent.find((s) => s.lookup.barcode === barcode)?.lookup;

  // A recent scan opens from its saved copy; look it up again for a newer list.
  useEffect(() => {
    refresh(barcode);
  }, [barcode, refresh]);

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'left', 'right']}>
      <ScreenHeader title="Result" />
      <ScrollView contentContainerStyle={styles.content}>
        {!lookup ? (
          <ActivityIndicator style={styles.loading} color={colors.textMuted} />
        ) : lookup.found && lookup.product ? (
          <Found lookup={lookup} />
        ) : (
          <Card style={styles.gap}>
            <AppText variant="cardTitle">We don’t have this product yet</AppText>
            <AppText variant="bodySmall" color={colors.textBody}>
              Barcode {printedBarcode(lookup.barcode)} isn’t in our data. Photograph its ingredient
              list to check it: the list is saved, so the next scan finds it.
            </AppText>
            <PhotographLabelButton barcode={lookup.barcode} />
          </Card>
        )}
      </ScrollView>
    </SafeAreaView>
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
        />
      ) : (
        <Card style={styles.gap}>
          <AppText variant="cardTitle">We don’t have this product’s ingredients yet</AppText>
          <AppText variant="bodySmall" color={colors.textBody}>
            Without an ingredient list there’s nothing to check it against. Photograph the list on
            the package to check it: it’s saved, so the next scan finds it.
          </AppText>
          <PhotographLabelButton barcode={lookup.barcode} />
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
      <AppText variant="fine" color={colors.textMuted}>
        Verdicts come from the ingredient list and verified rules. If you’re unsure, check the
        package.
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
});
