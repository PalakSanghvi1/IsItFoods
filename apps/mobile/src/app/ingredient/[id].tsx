import { useLocalSearchParams } from 'expo-router';
import { ScrollView, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppText } from '../../components/AppText';
import { IngredientDetails } from '../../components/ingredient/IngredientDetails';
import { ScreenHeader } from '../../components/ScreenHeader';
import { usePreferences } from '../../diets/PreferencesProvider';
import { useKnowledge } from '../../knowledge/KnowledgeProvider';
import { entryAcrossDiets } from '../../ingredient/entry';
import { colors, spacing } from '../../theme/tokens';

/**
 * One ingredient database entry from the ingredient lookup, outside any product: the same details
 * as a result's ingredient screen, with each checked diet's verdict for the entry itself, or for
 * what the shopper typed (`as`) when a qualifier in it narrowed the entry ("soy lecithin").
 */
export default function LookupEntryScreen() {
  const { id, as } = useLocalSearchParams<{ id: string; as?: string }>();
  const { prefs } = usePreferences();
  const { kb } = useKnowledge();
  const entry = kb.ingredients.find((i) => i.id === id);

  if (!entry) {
    return (
      <SafeAreaView style={styles.screen} edges={['top', 'left', 'right']}>
        <ScreenHeader title="Ingredient" backLabel="Back to ingredient lookup" />
        <AppText variant="bodySmall" color={colors.textMuted} style={styles.missing}>
          This ingredient isn’t in our ingredient database.
        </AppText>
      </SafeAreaView>
    );
  }

  const { diets, narrowing } = entryAcrossDiets(entry.id, prefs, kb, as);

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'left', 'right']}>
      <ScreenHeader title={entry.name} backLabel="Back to ingredient lookup" />
      <ScrollView contentContainerStyle={styles.content}>
        <IngredientDetails
          entry={entry}
          diets={diets}
          {...(narrowing !== undefined && { narrowing })}
        />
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
    gap: spacing.card,
    paddingHorizontal: spacing.gutter,
    paddingBottom: spacing.gutter,
  },
  missing: {
    paddingHorizontal: spacing.gutter,
  },
});
