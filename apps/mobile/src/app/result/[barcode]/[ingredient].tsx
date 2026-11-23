import { router, useLocalSearchParams } from 'expo-router';
import { ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppText } from '../../../components/AppText';
import { Card, SecondaryButton } from '../../../components/controls';
import { IngredientDetails } from '../../../components/ingredient/IngredientDetails';
import { ScreenHeader } from '../../../components/ScreenHeader';
import { ToneChip } from '../../../components/ToneChip';
import { usePreferences } from '../../../diets/PreferencesProvider';
import { useKnowledge } from '../../../knowledge/KnowledgeProvider';
import {
  CHECKED_BY_US,
  checkedSentence,
  entryChecks,
  entryInProduct,
  STALE_CHECK,
} from '../../../result/explain';
import { checkLabel, productName as nameOf, ruleProduct } from '../../../scan/product';
import { useScans } from '../../../scan/ScansProvider';
import { colors, spacing, verifiedTone } from '../../../theme/tokens';

/**
 * One ingredient in a product, from the mockup: how it fares for each diet, what the ingredient
 * database says about it, the settings involved, what we've checked about it in this product
 * (step 4.8b), and what would settle it.
 */
export default function IngredientScreen() {
  const { barcode, ingredient: id } = useLocalSearchParams<{
    barcode: string;
    ingredient: string;
  }>();
  const { prefs } = usePreferences();
  const { kb, rules } = useKnowledge();
  const { lookups, recent } = useScans();
  const lookup = lookups[barcode] ?? recent.find((s) => s.lookup.barcode === barcode)?.lookup;
  const entry = kb.ingredients.find((i) => i.id === id);

  if (!entry || !lookup?.ingredients || !lookup.product) {
    return (
      <SafeAreaView style={styles.screen} edges={['top', 'left', 'right']}>
        <ScreenHeader title="Ingredient" backLabel="Back to result" />
      </SafeAreaView>
    );
  }

  const { judgements, stale } = checkLabel(lookup.ingredients.text, prefs, kb, {
    rules,
    product: ruleProduct(lookup.barcode, lookup.product),
  });
  const diets = entryInProduct(entry.id, judgements, kb);
  const checks = entryChecks(entry.id, judgements, rules, kb);
  const checkedBefore = stale.some((r) => r.ingredient === entry.id);
  const productName = nameOf(lookup.product.name, lookup.product.brand);

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'left', 'right']}>
      <ScreenHeader title={entry.name} backLabel="Back to result" />
      <ScrollView contentContainerStyle={styles.content}>
        <IngredientDetails entry={entry} diets={diets}>
          <Card style={styles.product}>
            <View style={styles.title}>
              <AppText variant="heading" accessibilityRole="header">
                For this product
              </AppText>
              {checks.length > 0 && <ToneChip label={CHECKED_BY_US} tone={verifiedTone} />}
            </View>
            {checks.map((c) => (
              <AppText key={c.rule.id} variant="bodySmall" color={colors.textBody}>
                {checkedSentence(c.rule, c.withinName)}
              </AppText>
            ))}
            {checkedBefore && (
              <AppText variant="bodySmall" color={colors.textBody}>
                {STALE_CHECK}
              </AppText>
            )}
            {checks.length === 0 && !checkedBefore && (
              <AppText variant="bodySmall" color={colors.textBody}>
                We haven’t checked it for {productName} yet.
              </AppText>
            )}
          </Card>
        </IngredientDetails>
        {(entry.mayComeFrom ?? []).length > 0 && (
          <SecondaryButton
            label="I know the answer"
            onPress={() =>
              router.push({
                pathname: '/correction/[barcode]',
                params: { barcode, ingredient: entry.id },
              })
            }
          />
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.background,
  },
  content: {
    gap: 14,
    paddingHorizontal: spacing.gutter,
    paddingBottom: 24,
  },
  product: {
    gap: spacing.card,
  },
  title: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.md,
  },
});
