import type { Diet } from '@isitfoods/engine';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import {
  alwaysAvoided,
  choosePreset,
  enabledDiets,
  isCustom,
  presetLabel,
  setDietEnabled,
  setSetting,
  settingValues,
  setTreatCantConfirmAsNo,
} from '../../diets/preferences';
import { usePreferences } from '../../diets/PreferencesProvider';
import { useKnowledge } from '../../knowledge/KnowledgeProvider';
import { colors, radii, spacing, verdictTones, verifiedTone } from '../../theme/tokens';
import { AppText } from '../AppText';
import { Card, CheckboxCard, SegmentedControl, SettingRow } from '../controls';
import { OverridesCard } from './OverridesCard';

/**
 * One line about each diet, under its name in "Check products for". What each diet excludes in
 * full comes from the ingredient database, on the diet's own card.
 */
const SUMMARIES: Record<string, string> = {
  vegetarian: 'No meat, fish or eggs',
  vegan: 'No animal products at all',
  jain: 'Vegetarian, plus no roots, honey, mushrooms or alcohol',
};

/**
 * The My diets screen's content. On the first-run screen (`firstRun`) it's just the diets and their
 * settings, and any diet can be unticked; afterwards at least one stays ticked.
 */
export function MyDiets({ firstRun = false }: { firstRun?: boolean }) {
  const { prefs, update } = usePreferences();
  const { kb } = useKnowledge();
  const [lastDietNote, setLastDietNote] = useState(false);
  const checked = enabledDiets(prefs, kb);

  function toggle(diet: Diet) {
    const enabled = !prefs.diets[diet.id]?.enabled;
    if (!enabled && !firstRun && checked.length === 1) {
      setLastDietNote(true);
      return;
    }
    setLastDietNote(false);
    update((p) => setDietEnabled(p, diet.id, enabled));
  }

  return (
    <View style={styles.content}>
      <View style={styles.picker}>
        <AppText variant="heading" style={styles.legend} accessibilityRole="header">
          Check products for
        </AppText>
        {kb.diets.map((diet) => {
          const summary = SUMMARIES[diet.id];
          return (
            <CheckboxCard
              key={diet.id}
              title={diet.label}
              {...(summary !== undefined && { subtitle: summary })}
              checked={prefs.diets[diet.id]?.enabled ?? false}
              onPress={() => toggle(diet)}
            />
          );
        })}
        {lastDietNote && (
          <AppText variant="captionStrong" color={verdictTones.no.text} accessibilityRole="alert">
            Keep at least one diet ticked.
          </AppText>
        )}
      </View>

      {checked.map((diet) => (
        <DietCard key={diet.id} diet={diet} />
      ))}

      {!firstRun && (
        <>
          <OverridesCard />
          <Card style={styles.allDiets}>
            <AppText variant="cardTitle" style={styles.allDietsTitle} accessibilityRole="header">
              All diets
            </AppText>
            <SettingRow
              label={'Treat "Can’t confirm" as No'}
              value={prefs.treatCantConfirmAsNo}
              onChange={(value) => update((p) => setTreatCantConfirmAsNo(p, value))}
            />
          </Card>
        </>
      )}
    </View>
  );
}

/** A checked diet's card: what it always avoids, its presets and its settings. */
function DietCard({ diet }: { diet: Diet }) {
  const { prefs, update } = usePreferences();
  const { kb } = useKnowledge();
  const pref = prefs.diets[diet.id]!;
  const values = settingValues(diet, pref);
  const hasPresets = diet.presets.length > 1;
  const custom = isCustom(pref);

  return (
    <Card style={styles.dietCard}>
      <View style={styles.dietHeader}>
        <AppText variant="cardTitle" accessibilityRole="header">
          {diet.label}
        </AppText>
        {hasPresets && custom && (
          <View style={[styles.badge, { backgroundColor: verifiedTone.background }]}>
            <AppText variant="chip" color={verifiedTone.text}>
              Custom
            </AppText>
          </View>
        )}
      </View>
      <AppText variant="caption" color={colors.textMuted} style={styles.avoided}>
        Always avoided: {alwaysAvoided(diet, kb)}.
      </AppText>
      {hasPresets && (
        <View style={styles.presets}>
          <SegmentedControl
            options={diet.presets.map((p) => ({ value: p, label: presetLabel(p) }))}
            value={custom ? null : pref.preset}
            onChange={(preset) => update((p) => choosePreset(p, kb, diet.id, preset))}
          />
        </View>
      )}
      {diet.settings.map((setting) => (
        <SettingRow
          key={setting.id}
          label={setting.label}
          value={values[setting.id] ?? false}
          onChange={(value) => update((p) => setSetting(p, kb, diet.id, setting.id, value))}
        />
      ))}
    </Card>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: spacing.section,
  },
  picker: {
    gap: spacing.md,
  },
  legend: {
    marginBottom: spacing.xs,
  },
  dietCard: {
    paddingBottom: spacing.sm,
  },
  dietHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  badge: {
    paddingVertical: 2,
    paddingHorizontal: spacing.md,
    borderRadius: radii.pill,
  },
  avoided: {
    marginTop: spacing.xs,
    marginBottom: spacing.md,
  },
  presets: {
    marginBottom: spacing.md,
  },
  allDiets: {
    paddingBottom: 10,
  },
  allDietsTitle: {
    marginBottom: spacing.sm,
  },
});
