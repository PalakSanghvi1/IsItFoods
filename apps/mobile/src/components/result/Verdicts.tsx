import { knowledgeBase as kb } from '@isitfoods/engine';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { usePreferences } from '../../diets/PreferencesProvider';
import { emailDraft, headline, highlightLabel, settleSteps, whyItems } from '../../result/explain';
import { judgeProduct } from '../../scan/product';
import { colors, radii, spacing } from '../../theme/tokens';
import { AppText } from '../AppText';
import { SegmentedControl } from '../controls';
import { IngredientList, SettleCard, VerdictCard, WhyList } from './sections';

/**
 * Everything on a result that depends on the chosen diet: the tabs, the verdict, how to settle a
 * doubt, why, and the highlighted list. Used for a looked-up product and for a label photo or a
 * typed list.
 */
export function Verdicts({
  text,
  productName,
  brand,
  barcode,
}: {
  /** The ingredient list to judge. */
  text: string;
  /** For the email to the brand: the product's name, or "this product". */
  productName: string;
  brand: string;
  /** Links each reason to its ingredient's page; without one, reasons aren't links. */
  barcode?: string;
}) {
  const { prefs } = usePreferences();
  const judgements = judgeProduct(text, prefs, kb);
  const [chosen, setChosen] = useState(judgements[0]?.dietId ?? '');
  // The chosen diet can disappear if the shopper unticks it in My diets.
  const judgement = judgements.find((j) => j.dietId === chosen) ?? judgements[0];
  if (!judgement) return null;

  const items = whyItems(judgement.verdict);
  const verdict = judgement.verdict.verdict;
  const head = headline(verdict, items, judgement.diet, judgement.verdict.reasons);
  const draft = emailDraft(productName, judgement.diet, items);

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
      {items.length > 0 && <WhyList items={items} barcode={barcode} />}
      <IngredientList segments={highlightLabel(text, judgement.verdict)} />
    </>
  );
}

const styles = StyleSheet.create({
  note: {
    paddingVertical: spacing.lg,
    paddingHorizontal: spacing.card,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.tile,
  },
});
