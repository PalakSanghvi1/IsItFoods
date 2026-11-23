import { router } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import {
  AccessibilityInfo,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppText } from '../../components/AppText';
import { Icon } from '../../components/Icon';
import { ScreenHeader } from '../../components/ScreenHeader';
import { VerdictChip } from '../../components/VerdictChip';
import { usePreferences } from '../../diets/PreferencesProvider';
import { useKnowledge } from '../../knowledge/KnowledgeProvider';
import { entryAcrossDiets } from '../../ingredient/entry';
import { lookUpIngredients, type LookupRow } from '../../ingredient/lookup';
import { colors, minTouchTarget, radii, spacing, textStyles } from '../../theme/tokens';

/** How an override shows on a result, as in My overrides. */
const OVERRIDE_LABELS = { allow: 'Always OK', avoid: 'Always avoid' } as const;

/**
 * The ingredient lookup (build plan step 4.8d): type an ingredient as a label prints it, and see
 * the ingredient database entries it reads as, each with every checked diet's verdict. Works
 * without a connection, since the ingredient database is on the phone.
 */
export default function IngredientLookupScreen() {
  const { kb } = useKnowledge();
  const [text, setText] = useState('');
  const lookup = useMemo(() => lookUpIngredients(text, kb), [text, kb]);
  const typed = text.trim();
  const found = lookup.rows.length;

  // VoiceOver doesn't read a changed list by itself: say how many were found once typing pauses.
  useEffect(() => {
    if (typed === '') return;
    const timer = setTimeout(() => {
      AccessibilityInfo.announceForAccessibility(
        found === 0 ? 'No matches' : `${found} ${found === 1 ? 'ingredient' : 'ingredients'} found`,
      );
    }, 1000);
    return () => clearTimeout(timer);
  }, [typed, found]);

  function open(row: LookupRow) {
    router.push({
      pathname: '/ingredient/[id]',
      params: { id: row.ingredient.id, ...(row.narrowing && { as: row.narrowing.phrase }) },
    });
  }

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'left', 'right']}>
      <ScreenHeader title="Look up an ingredient" />
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
      >
        <View style={styles.field}>
          <AppText variant="fieldLabel">Ingredient, as the label prints it</AppText>
          <TextInput
            value={text}
            onChangeText={setText}
            onSubmitEditing={() => {
              const best = lookup.rows[0];
              if (best) open(best);
            }}
            accessibilityLabel="Ingredient, as the label prints it"
            placeholder="e.g. mono and diglycerides"
            placeholderTextColor={colors.textMuted}
            autoFocus
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            clearButtonMode="while-editing"
            style={styles.input}
          />
        </View>

        {typed === '' ? (
          <AppText variant="bodySmall" color={colors.textMuted}>
            See what an ingredient can come from, and what your diets make of it. Spellings and
            E-numbers work too, such as E471.
          </AppText>
        ) : lookup.rows.length === 0 ? (
          <AppText variant="bodySmall" color={colors.textMuted}>
            “{typed}” isn’t in our ingredient database yet. Check the spelling against the package.
          </AppText>
        ) : (
          <View style={styles.results}>
            {lookup.asList && (
              <View style={styles.asList}>
                <AppText variant="caption" color={colors.textMuted}>
                  This reads as a list, so each ingredient below is judged on its own.
                </AppText>
                <Pressable
                  onPress={() =>
                    router.push({ pathname: '/label', params: { mode: 'type', text: typed } })
                  }
                  accessibilityRole="link"
                  style={styles.link}
                >
                  <AppText variant="buttonSmall" color={colors.accent}>
                    Check it as a list
                  </AppText>
                </Pressable>
              </View>
            )}
            {lookup.rows.map((row) => (
              <ResultRow key={row.ingredient.id} row={row} onPress={() => open(row)} />
            ))}
            {lookup.unrecognized.length > 0 && (
              <AppText variant="caption" color={colors.textMuted}>
                Not in our ingredient database yet: {lookup.unrecognized.join(', ')}.
              </AppText>
            )}
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function ResultRow({ row, onPress }: { row: LookupRow; onPress: () => void }) {
  const { prefs } = usePreferences();
  const { kb } = useKnowledge();
  const { diets } = entryAcrossDiets(row.ingredient.id, prefs, kb, row.narrowing?.phrase);
  const detail = row.narrowing
    ? `As “${row.narrowing.phrase}”`
    : row.spelling !== undefined
      ? `Includes ${row.spelling}`
      : undefined;
  const override = diets.find((d) => d.override)?.override;

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      <View style={styles.rowText}>
        <AppText variant="itemTitle">{row.ingredient.name}</AppText>
        {detail !== undefined && (
          <AppText variant="caption" color={colors.textMuted}>
            {detail}
          </AppText>
        )}
        {override !== undefined && (
          <AppText variant="captionStrong" color={colors.textMuted}>
            Your override: {OVERRIDE_LABELS[override]}
          </AppText>
        )}
        {row.warnings.map((w) => (
          <AppText key={w} variant="caption" color={colors.textMuted}>
            {w}.
          </AppText>
        ))}
        <View style={styles.chips}>
          {diets.map((d) => (
            <VerdictChip key={d.dietId} diet={d.name} verdict={d.verdict} />
          ))}
        </View>
      </View>
      <Icon name="forward" size={18} color={colors.textMuted} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.background,
  },
  content: {
    gap: spacing.section,
    paddingTop: spacing.md,
    paddingHorizontal: spacing.gutter,
    paddingBottom: spacing.gutter,
  },
  field: {
    gap: spacing.sm,
  },
  input: {
    ...textStyles.input,
    minHeight: minTouchTarget + spacing.xs,
    paddingHorizontal: spacing.card,
    color: colors.text,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.button,
  },
  results: {
    gap: spacing.md,
  },
  asList: {
    gap: spacing.xs,
  },
  link: {
    minHeight: minTouchTarget,
    alignSelf: 'flex-start',
    justifyContent: 'center',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.lg,
    paddingHorizontal: spacing.card,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.tile,
  },
  pressed: {
    backgroundColor: colors.background,
  },
  rowText: {
    flex: 1,
    gap: spacing.xs,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
});
