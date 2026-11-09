import { knowledgeBase as kb } from '@isitfoods/engine';
import { useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';
import { ActivityIndicator, Linking, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppText } from '../../components/AppText';
import { Card } from '../../components/controls';
import { ScreenHeader } from '../../components/ScreenHeader';
import { VerdictChip } from '../../components/VerdictChip';
import { usePreferences } from '../../diets/PreferencesProvider';
import type { ProductLookup } from '../../scan/lookup';
import { checkLabelNote, displayName, labelVerdicts, sourceLine } from '../../scan/product';
import { useScans } from '../../scan/ScansProvider';
import { colors, radii, spacing } from '../../theme/tokens';

/**
 * A scanned product: what it is, where its ingredients came from, and each diet's verdict. Step 4.4
 * turns this into the mockup's full result, with a tab per diet, the reasons and the highlighted
 * ingredients.
 */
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
              Barcode {lookup.barcode.replace(/^0+(?=\d{12})/, '')} isn’t in our data, so there are
              no ingredients to check.
            </AppText>
          </Card>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function Found({ lookup }: { lookup: ProductLookup }) {
  const { prefs } = usePreferences();
  const product = lookup.product!;
  const ingredients = lookup.ingredients;
  const results = ingredients ? labelVerdicts(ingredients.text, prefs, kb) : null;
  const details = [product.brand && displayName(product.brand), product.size].filter(Boolean);
  const note = checkLabelNote(lookup.checkLabelReasons);

  return (
    <>
      <Card style={styles.gap}>
        <View style={styles.titleBlock}>
          <AppText variant="productName">{displayName(product.name)}</AppText>
          {details.length > 0 && (
            <AppText variant="bodySmall" color={colors.textMuted}>
              {details.join(' · ')}
            </AppText>
          )}
        </View>
        {ingredients && (
          <View style={styles.source}>
            <AppText variant="captionStrong">{sourceLine(ingredients)}</AppText>
            {note !== null && (
              <AppText variant="fine" color={colors.textMuted}>
                {note}
              </AppText>
            )}
          </View>
        )}
      </Card>

      {results ? (
        <View style={styles.gap}>
          <AppText variant="heading" accessibilityRole="header">
            Your diets
          </AppText>
          <View style={styles.chips}>
            {results.map((r) => (
              <VerdictChip key={r.dietId} diet={r.name} verdict={r.verdict} />
            ))}
          </View>
        </View>
      ) : (
        <Card style={styles.gap}>
          <AppText variant="cardTitle">We don’t have this product’s ingredients yet</AppText>
          <AppText variant="bodySmall" color={colors.textBody}>
            Without an ingredient list there’s nothing to check it against.
          </AppText>
        </Card>
      )}

      {ingredients && (
        <Card style={styles.gap}>
          <AppText variant="heading" accessibilityRole="header">
            Ingredients
          </AppText>
          <AppText variant="label" color={colors.textBody}>
            {ingredients.text}
          </AppText>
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
  titleBlock: {
    gap: 3,
  },
  source: {
    gap: 2,
    paddingVertical: 10,
    paddingHorizontal: spacing.lg,
    backgroundColor: colors.background,
    borderRadius: radii.button,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
});
