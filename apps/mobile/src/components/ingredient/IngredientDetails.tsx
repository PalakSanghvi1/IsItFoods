import { phraseKey, type Ingredient } from '@isitfoods/engine';
import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import type { Narrowing } from '../../ingredient/entry';
import { useKnowledge } from '../../knowledge/KnowledgeProvider';
import { CHECK_PACKAGE_NOTE } from '../../result/check-package';
import type { EntryInDiet } from '../../result/explain';
import {
  colors,
  minTouchTarget,
  radii,
  spacing,
  verdictLabels,
  verdictTones,
} from '../../theme/tokens';
import { AppText } from '../AppText';
import { Card } from '../controls';
import { ToneChip } from '../ToneChip';

/**
 * One ingredient database entry, from the mockup's ingredient screen: what kind of ingredient it
 * is, how it fares for each diet, what the database says about it, the settings involved, and
 * what would settle it. Every line is the database's own text in a fixed template (CLAUDE.md,
 * rule 4). The result's ingredient screen adds its product card as `children`; the ingredient
 * lookup passes `narrowing` when the verdicts are for what the shopper typed ("soy lecithin").
 */
export function IngredientDetails({
  entry,
  diets,
  narrowing,
  children,
}: {
  entry: Ingredient;
  diets: EntryInDiet[];
  narrowing?: Narrowing;
  children?: ReactNode;
}) {
  const { kb } = useKnowledge();
  const labels = new Map(kb.categories.map((c) => [c.id, c.label]));
  const group = kb.groups.find((g) => g.id === entry.group)?.label;
  const nameKey = phraseKey(entry.name);
  const aliases = entry.aliases.filter((a) => phraseKey(a) !== nameKey).slice(0, 8);
  const settings = [...new Map(diets.flatMap((d) => d.settings).map((s) => [s.id, s])).values()];
  const override = diets.find((d) => d.override)?.override;

  return (
    <>
      {(group !== undefined || aliases.length > 0) && (
        <View style={styles.intro}>
          {group !== undefined && (
            <AppText variant="captionStrong" color={colors.textMuted}>
              {group}
            </AppText>
          )}
          {aliases.length > 0 && (
            <AppText variant="caption" color={colors.textMuted}>
              Also listed as: {aliases.join(', ')}
            </AppText>
          )}
        </View>
      )}

      {narrowing !== undefined && <AsTyped narrowing={narrowing} />}

      {diets.length > 0 && (
        <Card style={styles.dietRows}>
          {diets.map((d, i) => (
            <View key={d.dietId} style={[styles.dietRow, i > 0 && styles.divider]}>
              <AppText variant="listItem">{d.name}</AppText>
              <ToneChip label={verdictLabels[d.verdict]} tone={verdictTones[d.verdict]} />
            </View>
          ))}
        </Card>
      )}

      <Card style={styles.facts}>
        {narrowing !== undefined && (
          <AppText variant="captionStrong" color={colors.textMuted}>
            In general
          </AppText>
        )}
        {(entry.alwaysContains?.length ?? 0) > 0 && (
          <Fact title="Always contains">
            {entry.alwaysContains!.map((c) => labels.get(c) ?? c).join(' · ')}
          </Fact>
        )}
        {(entry.mayComeFrom?.length ?? 0) > 0 && (
          <Fact title="Could come from">
            {entry.mayComeFrom!.map((c) => labels.get(c) ?? c).join(' · ')}
          </Fact>
        )}
        {entry.typicalSourceUs !== undefined && (
          <Fact title="What it usually is in the US">{entry.typicalSourceUs}</Fact>
        )}
        {entry.concern !== undefined && (
          <Fact title="How likely is a problem?">{entry.concern}</Fact>
        )}
        {entry.commonIn !== undefined && <Fact title="Common in">{entry.commonIn}</Fact>}
        {entry.notes !== undefined && <Fact title="Notes">{entry.notes}</Fact>}
      </Card>

      {(settings.length > 0 || override !== undefined) && (
        <Card style={styles.settings}>
          <AppText variant="captionStrong" color={colors.textMuted}>
            {settings.length + (override ? 1 : 0) > 1 ? 'Your settings' : 'Your setting'}
          </AppText>
          {settings.map((s) => (
            <SettingLine key={s.id} label={s.label} state="On" />
          ))}
          {override !== undefined && (
            <SettingLine
              label={`Your override for ${entry.name.toLowerCase()}`}
              state={override === 'allow' ? 'Always OK' : 'Always avoid'}
            />
          )}
        </Card>
      )}

      {diets.some((d) => d.alwaysAvoided.length > 0) && (
        <Card style={styles.facts}>
          {diets
            .filter((d) => d.alwaysAvoided.length > 0)
            .map((d) => (
              <AppText key={d.dietId} variant="bodySmall" color={colors.textBody}>
                {d.name} always avoids{' '}
                {d.alwaysAvoided.map((a) => a.charAt(0).toLowerCase() + a.slice(1)).join(' and ')},
                whatever the settings.
              </AppText>
            ))}
        </Card>
      )}

      {children}

      {entry.howToResolve !== undefined && (
        <Card style={styles.facts}>
          <AppText variant="heading" accessibilityRole="header">
            What would settle it
          </AppText>
          {entry.howToResolve
            .split(';')
            .map((s) => s.trim())
            .filter(Boolean)
            .map((step) => (
              <View key={step} style={styles.bullet}>
                <AppText variant="bodySmall" color={colors.textBody}>
                  •
                </AppText>
                <AppText variant="bodySmall" color={colors.textBody} style={styles.flex}>
                  {step.charAt(0).toUpperCase() + step.slice(1)}
                </AppText>
              </View>
            ))}
        </Card>
      )}

      <AppText variant="fine" color={colors.textMuted}>
        {CHECK_PACKAGE_NOTE}
      </AppText>
    </>
  );
}

/**
 * What the qualifier in the shopper's text says, from the database: "soy" in "soy lecithin" names
 * the plant it comes from, which rules out eggs. The diet rows below are for the text as typed.
 */
function AsTyped({ narrowing }: { narrowing: Narrowing }) {
  return (
    <Card style={styles.facts}>
      <AppText variant="heading" accessibilityRole="header">
        As “{narrowing.phrase}”
      </AppText>
      {narrowing.qualifiers.map((q) => (
        <AppText key={q.text} variant="bodySmall" color={colors.textBody}>
          “{q.text}”: {q.labels.map(lowerFirst).join(' or ')}.
        </AppText>
      ))}
      {narrowing.ruledOut.length > 0 && (
        <Fact title="That rules out">{narrowing.ruledOut.join(' · ')}</Fact>
      )}
      {narrowing.alwaysContains.length > 0 && (
        <Fact title="Always contains">{narrowing.alwaysContains.join(' · ')}</Fact>
      )}
      {narrowing.mayComeFrom.length > 0 && (
        <Fact title="Could still come from">{narrowing.mayComeFrom.join(' · ')}</Fact>
      )}
    </Card>
  );
}

function Fact({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={styles.fact}>
      <AppText variant="heading" accessibilityRole="header">
        {title}
      </AppText>
      <AppText variant="bodySmall" color={colors.textBody}>
        {children}
      </AppText>
    </View>
  );
}

function SettingLine({ label, state }: { label: string; state: string }) {
  return (
    <View style={styles.settingLine}>
      <View style={styles.flex}>
        <AppText variant="fieldLabel">{label}</AppText>
        <View style={styles.stateChip}>
          <AppText variant="chip" color={colors.accentPressed}>
            {state}
          </AppText>
        </View>
      </View>
      <Pressable
        onPress={() => router.push('/diets')}
        accessibilityRole="link"
        accessibilityLabel={`Change ${label}`}
        style={styles.change}
      >
        <AppText variant="buttonSmall" color={colors.accent}>
          Change
        </AppText>
      </Pressable>
    </View>
  );
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  intro: {
    gap: 2,
    marginLeft: spacing.xs,
  },
  dietRows: {
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.card,
  },
  dietRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    paddingVertical: 10,
  },
  divider: {
    borderTopWidth: 1,
    borderTopColor: colors.divider,
  },
  facts: {
    gap: spacing.card,
  },
  fact: {
    gap: spacing.xs,
  },
  settings: {
    gap: 10,
    paddingVertical: spacing.lg,
    paddingHorizontal: spacing.card,
  },
  settingLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  stateChip: {
    alignSelf: 'flex-start',
    marginTop: 2,
    paddingVertical: 1,
    paddingHorizontal: spacing.md,
    backgroundColor: colors.accentSoft,
    borderRadius: radii.pill,
  },
  change: {
    minHeight: minTouchTarget,
    justifyContent: 'center',
  },
  bullet: {
    flexDirection: 'row',
    gap: spacing.md,
  },
});
