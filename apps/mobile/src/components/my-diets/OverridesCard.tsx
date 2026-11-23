import type { Override } from '@isitfoods/engine';
import { useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';

import { searchIngredients } from '../../diets/ingredient-search';
import { removeOverride, setOverride } from '../../diets/preferences';
import { usePreferences } from '../../diets/PreferencesProvider';
import { useKnowledge } from '../../knowledge/KnowledgeProvider';
import { colors, radii, spacing, textStyles, verdictTones, type Tone } from '../../theme/tokens';
import { AppText } from '../AppText';
import { Card, hitSlopFor } from '../controls';
import { Icon } from '../Icon';

const modes: Record<Override, { label: string; tone: Tone }> = {
  allow: { label: 'Always OK', tone: verdictTones.yes },
  avoid: { label: 'Always avoid', tone: verdictTones.no },
};

/**
 * "My overrides": ingredients the shopper always accepts or always avoids, whatever their diets
 * say. What they type is looked up in the ingredient database, because an override applies to a
 * whole database entry ("citric acid" is one of the fermentation-made additives).
 */
export function OverridesCard() {
  const { prefs, update } = usePreferences();
  const { kb } = useKnowledge();
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);

  const search = searchIngredients(draft, kb);
  const names = new Map(kb.ingredients.map((i) => [i.id, i.name]));

  function add(override: Override) {
    if (draft.trim() === '') {
      setError('Type an ingredient first.');
      return;
    }
    if (!search.match) {
      setError(
        search.suggestions.length > 0
          ? 'Pick one of the ingredients above.'
          : 'Only ingredients in the database can have an override.',
      );
      return;
    }
    const id = search.match.ingredient.id;
    update((p) => setOverride(p, id, override));
    setDraft('');
    setError(null);
    setAdding(false);
  }

  return (
    <Card style={styles.card}>
      <AppText variant="cardTitle">My overrides</AppText>
      <AppText variant="caption" color={colors.textMuted}>
        Your own exceptions. They only change your verdicts, and the result says when one was used.
      </AppText>

      {prefs.overrides.map((o) => {
        const name = names.get(o.ingredient) ?? o.ingredient;
        const mode = modes[o.override];
        return (
          <View key={o.ingredient} style={styles.override}>
            <AppText variant="listItem" style={styles.overrideName}>
              {name}
            </AppText>
            <View style={[styles.chip, { backgroundColor: mode.tone.background }]}>
              <AppText variant="chip" color={mode.tone.text}>
                {mode.label}
              </AppText>
            </View>
            <Pressable
              onPress={() => update((p) => removeOverride(p, o.ingredient))}
              accessibilityRole="button"
              accessibilityLabel={`Remove override for ${name}`}
              hitSlop={hitSlopFor(36)}
              style={styles.remove}
            >
              <Icon name="close" size={16} color={colors.textMuted} strokeWidth={2.2} />
            </Pressable>
          </View>
        );
      })}
      {prefs.overrides.length === 0 && (
        <AppText variant="bodySmall" color={colors.textMuted}>
          No overrides yet.
        </AppText>
      )}

      {adding ? (
        <View style={styles.form}>
          <AppText variant="fieldLabel">Ingredient</AppText>
          <TextInput
            value={draft}
            onChangeText={(text) => {
              setDraft(text);
              setError(null);
            }}
            placeholder="e.g. citric acid"
            placeholderTextColor={colors.textMuted}
            accessibilityLabel="Ingredient"
            autoCapitalize="none"
            autoCorrect={false}
            autoFocus
            returnKeyType="done"
            style={styles.input}
          />
          <Lookup
            draft={draft}
            search={search}
            onPick={(name) => {
              setDraft(name);
              setError(null);
            }}
          />
          <View style={styles.buttons}>
            {(['allow', 'avoid'] as const).map((override) => (
              <Pressable
                key={override}
                onPress={() => add(override)}
                accessibilityRole="button"
                style={styles.modeButton}
              >
                <AppText variant="buttonSmall" color={modes[override].tone.text}>
                  {modes[override].label}
                </AppText>
              </Pressable>
            ))}
          </View>
          {error !== null && (
            <AppText variant="captionStrong" color={verdictTones.no.text} accessibilityRole="alert">
              {error}
            </AppText>
          )}
        </View>
      ) : (
        <Pressable
          onPress={() => setAdding(true)}
          accessibilityRole="button"
          style={styles.addButton}
        >
          <AppText variant="button" color={colors.accent}>
            Add an ingredient
          </AppText>
        </Pressable>
      )}
    </Card>
  );
}

/** What the typed text matches in the ingredient database, or entries to pick from. */
function Lookup({
  draft,
  search,
  onPick,
}: {
  draft: string;
  search: ReturnType<typeof searchIngredients>;
  onPick: (name: string) => void;
}) {
  if (search.match) {
    const { ingredient, spelling } = search.match;
    return (
      <AppText variant="caption" color={colors.textMuted}>
        Applies to:{' '}
        <AppText variant="captionStrong" color={colors.text}>
          {ingredient.name}
        </AppText>
        {spelling !== undefined && `, which includes ${spelling}`}
      </AppText>
    );
  }
  if (search.suggestions.length > 0) {
    return (
      <View style={styles.suggestions}>
        {search.suggestions.map(({ ingredient, spelling }, i) => (
          <Pressable
            key={ingredient.id}
            onPress={() => onPick(ingredient.name)}
            accessibilityRole="button"
            accessibilityHint="Uses this ingredient"
            style={[styles.suggestion, i > 0 && styles.suggestionDivider]}
          >
            <AppText variant="listItem">{ingredient.name}</AppText>
            {spelling !== undefined && (
              <AppText variant="caption" color={colors.textMuted}>
                Includes {spelling}
              </AppText>
            )}
          </Pressable>
        ))}
      </View>
    );
  }
  if (draft.trim() === '') return null;
  return (
    <AppText variant="caption" color={colors.textMuted}>
      Not in the ingredient database yet.
    </AppText>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: 10,
  },
  override: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: spacing.md,
    paddingLeft: spacing.lg,
    paddingRight: spacing.sm,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.button,
  },
  overrideName: {
    flex: 1,
  },
  chip: {
    paddingVertical: 2,
    paddingHorizontal: spacing.md,
    borderRadius: radii.pill,
  },
  remove: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 18,
  },
  addButton: {
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.borderDashed,
    borderRadius: radii.button,
  },
  form: {
    gap: spacing.md,
    padding: spacing.lg,
    backgroundColor: colors.background,
    borderRadius: radii.button,
  },
  input: {
    ...textStyles.input,
    height: 46,
    paddingHorizontal: spacing.lg,
    color: colors.text,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.button,
  },
  suggestions: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.button,
    overflow: 'hidden',
  },
  suggestion: {
    minHeight: 44,
    justifyContent: 'center',
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.lg,
  },
  suggestionDivider: {
    borderTopWidth: 1,
    borderTopColor: colors.divider,
  },
  buttons: {
    flexDirection: 'row',
    gap: spacing.md,
  },
  modeButton: {
    flex: 1,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.button,
  },
});
