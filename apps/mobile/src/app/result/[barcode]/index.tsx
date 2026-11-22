import { knowledgeBase as kb } from '@isitfoods/engine';
import { useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Linking, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppText } from '../../../components/AppText';
import { Card, SegmentedControl } from '../../../components/controls';
import {
  IngredientList,
  ProductCard,
  SettleCard,
  VerdictCard,
  WhyList,
} from '../../../components/result/sections';
import { ScreenHeader } from '../../../components/ScreenHeader';
import { usePreferences } from '../../../diets/PreferencesProvider';
import {
  emailDraft,
  headline,
  highlightLabel,
  settleSteps,
  whyItems,
} from '../../../result/explain';
import type { ProductLookup } from '../../../scan/lookup';
import { photoCredit, PHOTO_LICENSE_URL } from '../../../scan/photo';
import { displayName, judgeProduct, printedBarcode, productName } from '../../../scan/product';
import { useScans } from '../../../scan/ScansProvider';
import { colors, radii, spacing } from '../../../theme/tokens';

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
              Barcode {printedBarcode(lookup.barcode)} isn’t in our data, so there are no
              ingredients to check.
            </AppText>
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
        <Verdicts lookup={lookup} text={lookup.ingredients.text} />
      ) : (
        <Card style={styles.gap}>
          <AppText variant="cardTitle">We don’t have this product’s ingredients yet</AppText>
          <AppText variant="bodySmall" color={colors.textBody}>
            Without an ingredient list there’s nothing to check it against.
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

/** The tabs, and everything that depends on which diet is chosen. */
function Verdicts({ lookup, text }: { lookup: ProductLookup; text: string }) {
  const { prefs } = usePreferences();
  const judgements = judgeProduct(text, prefs, kb);
  const [chosen, setChosen] = useState(judgements[0]?.dietId ?? '');
  // The chosen diet can disappear if the shopper unticks it in My diets.
  const judgement = judgements.find((j) => j.dietId === chosen) ?? judgements[0];
  if (!judgement) return null;

  const items = whyItems(judgement.verdict);
  const verdict = judgement.verdict.verdict;
  const head = headline(verdict, items, judgement.diet, judgement.verdict.reasons);
  const product = lookup.product!;
  const brand = product.brand ? displayName(product.brand) : 'the maker';
  const draft = emailDraft(productName(product.name, product.brand), judgement.diet, items);

  return (
    <>
      {judgements.length > 1 && (
        <SegmentedControl
          options={judgements.map((j) => ({ value: j.dietId, label: j.name }))}
          value={judgement.dietId}
          onChange={setChosen}
        />
      )}
      <VerdictCard
        verdict={verdict}
        title={judgements.length > 1 ? head.title : `${judgement.name}: ${head.title}`}
        summary={head.summary}
        treatAsNo={prefs.treatCantConfirmAsNo}
      />
      {verdict === 'cant_confirm' && (
        <SettleCard steps={settleSteps(items)} draft={draft} brand={brand} />
      )}
      {head.alsoUncertain !== undefined && (
        <View style={styles.note}>
          <AppText variant="bodySmall" color={colors.textBody}>
            {head.alsoUncertain}
          </AppText>
        </View>
      )}
      {items.length > 0 && <WhyList items={items} barcode={lookup.barcode} />}
      <IngredientList segments={highlightLabel(text, judgement.verdict)} />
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
  note: {
    paddingVertical: spacing.lg,
    paddingHorizontal: spacing.card,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.tile,
  },
});
