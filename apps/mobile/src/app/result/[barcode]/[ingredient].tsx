import { knowledgeBase as kb, type IngredientVerdict, type MatchVerdict } from '@isitfoods/engine';
import { router, useLocalSearchParams } from 'expo-router';
import { ScrollView, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppText } from '../../../components/AppText';
import { Card, SecondaryButton } from '../../../components/controls';
import { IngredientDetails } from '../../../components/ingredient/IngredientDetails';
import { ScreenHeader } from '../../../components/ScreenHeader';
import { usePreferences } from '../../../diets/PreferencesProvider';
import { entryInProduct } from '../../../result/explain';
import { judgeProduct, productName as nameOf } from '../../../scan/product';
import { useScans } from '../../../scan/ScansProvider';
import { colors, spacing } from '../../../theme/tokens';

/**
 * One ingredient in a product, from the mockup: how it fares for each diet, what the ingredient
 * database says about it, the settings involved, and what would settle it.
 */
export default function IngredientScreen() {
  const { barcode, ingredient: id } = useLocalSearchParams<{
    barcode: string;
    ingredient: string;
  }>();
  const { prefs } = usePreferences();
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

  const judgements = judgeProduct(lookup.ingredients.text, prefs, kb);
  const diets = entryInProduct(entry.id, judgements, kb);
  const settled = judgements.some((j) =>
    allMatches(j.verdict.ingredients).some((m) => m.ingredientId === entry.id && m.rules?.length),
  );
  const productName = nameOf(lookup.product.name, lookup.product.brand);

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'left', 'right']}>
      <ScreenHeader title={entry.name} backLabel="Back to result" />
      <ScrollView contentContainerStyle={styles.content}>
        <IngredientDetails entry={entry} diets={diets}>
          <Card style={styles.product}>
            <AppText variant="heading" accessibilityRole="header">
              For this product
            </AppText>
            <AppText variant="bodySmall" color={colors.textBody}>
              {settled
                ? `A verified rule settles where it comes from in ${productName}.`
                : `No verified rule for ${productName} yet.`}
            </AppText>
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

function allMatches(nodes: IngredientVerdict[]): MatchVerdict[] {
  return nodes.flatMap((n) => [...n.matches, ...allMatches(n.children)]);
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
});
