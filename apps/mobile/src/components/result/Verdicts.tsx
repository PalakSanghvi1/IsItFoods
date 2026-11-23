import type { Product } from '@isitfoods/engine';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { usePreferences } from '../../diets/PreferencesProvider';
import { useKnowledge } from '../../knowledge/KnowledgeProvider';
import {
  attentionCount,
  emailDraft,
  headline,
  highlightLabel,
  mayContainItems,
  settleSteps,
  whyItems,
} from '../../result/explain';
import { checkLabel } from '../../scan/product';
import { colors, radii, spacing } from '../../theme/tokens';
import { AppText } from '../AppText';
import { DietTabs } from './DietTabs';
import { IngredientList, MayContainNote, SettleCard, VerdictCard, WhyList } from './sections';

/**
 * Everything on a result that depends on the chosen diet: the tabs, each with its verdict, the
 * verdict with what needs attention, how to settle a doubt, why, the highlighted list, and last,
 * as the least important, the label's "May contain" warnings. Used for a looked-up product and for
 * a label photo or a typed list. With the product the list is for, its verified rules (step 4.8b)
 * settle what they can, and the Why list says which ingredients we checked.
 */
export function Verdicts({
  text,
  productName,
  brand,
  barcode,
  product,
}: {
  /** The ingredient list to judge. */
  text: string;
  /** For the email to the brand: the product's name, or "this product". */
  productName: string;
  brand: string;
  /** Links each reason to its ingredient's page; without one, reasons aren't links. */
  barcode?: string;
  /** The product the list is for (`ruleProduct`), so its verified rules count. */
  product?: Product;
}) {
  const { prefs } = usePreferences();
  const { kb, rules } = useKnowledge();
  const { judgements, mayContain, stale } = checkLabel(
    text,
    prefs,
    kb,
    product && { rules, product },
  );
  const [chosen, setChosen] = useState(judgements[0]?.dietId ?? '');
  // The chosen diet can disappear if the shopper unticks it in My diets.
  const judgement = judgements.find((j) => j.dietId === chosen) ?? judgements[0];
  if (!judgement) return null;

  const items = whyItems(judgement.verdict, stale);
  const verdict = judgement.verdict.verdict;
  const head = headline(verdict, items, judgement.diet, judgement.verdict.reasons);
  const count = attentionCount(verdict, items);
  const warnings = mayContainItems(mayContain);
  const draft = emailDraft(productName, judgement.diet, items);

  return (
    <>
      {judgements.length > 1 && (
        <DietTabs
          tabs={judgements.map((j) => ({
            dietId: j.dietId,
            name: j.name,
            verdict: j.verdict.verdict,
          }))}
          value={judgement.dietId}
          onChange={setChosen}
        />
      )}
      <VerdictCard
        verdict={verdict}
        title={judgements.length > 1 ? head.title : `${judgement.name}: ${head.title}`}
        summary={head.summary}
        treatAsNo={prefs.treatCantConfirmAsNo}
        {...(count !== null && { count })}
        {...(judgements.length > 1 && { spokenDiet: judgement.name })}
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
      {warnings.length > 0 && <MayContainNote items={warnings} />}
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
