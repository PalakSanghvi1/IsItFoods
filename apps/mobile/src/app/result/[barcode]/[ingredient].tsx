import {
  knowledgeBase as kb,
  phraseKey,
  type IngredientVerdict,
  type MatchVerdict,
} from '@isitfoods/engine';
import { router, useLocalSearchParams } from 'expo-router';
import type { ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppText } from '../../../components/AppText';
import { Card } from '../../../components/controls';
import { ScreenHeader } from '../../../components/ScreenHeader';
import { ToneChip } from '../../../components/ToneChip';
import { usePreferences } from '../../../diets/PreferencesProvider';
import { CHECK_PACKAGE_NOTE } from '../../../result/check-package';
import { entryInProduct } from '../../../result/explain';
import { judgeProduct, productName as nameOf } from '../../../scan/product';
import { useScans } from '../../../scan/ScansProvider';
import {
  colors,
  minTouchTarget,
  radii,
  spacing,
  verdictLabels,
  verdictTones,
} from '../../../theme/tokens';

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
  const labels = new Map(kb.categories.map((c) => [c.id, c.label]));
  const nameKey = phraseKey(entry.name);
  const aliases = entry.aliases.filter((a) => phraseKey(a) !== nameKey).slice(0, 8);
  const settings = [...new Map(diets.flatMap((d) => d.settings).map((s) => [s.id, s])).values()];
  const override = diets.find((d) => d.override)?.override;
  const settled = judgements.some((j) =>
    allMatches(j.verdict.ingredients).some((m) => m.ingredientId === entry.id && m.rules?.length),
  );
  const productName = nameOf(lookup.product.name, lookup.product.brand);

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'left', 'right']}>
      <ScreenHeader title={entry.name} backLabel="Back to result" />
      <ScrollView contentContainerStyle={styles.content}>
        {aliases.length > 0 && (
          <AppText variant="caption" color={colors.textMuted} style={styles.aliases}>
            Also listed as: {aliases.join(', ')}
          </AppText>
        )}

        <Card style={styles.dietRows}>
          {diets.map((d, i) => (
            <View key={d.dietId} style={[styles.dietRow, i > 0 && styles.divider]}>
              <AppText variant="listItem">{d.name}</AppText>
              <ToneChip label={verdictLabels[d.verdict]} tone={verdictTones[d.verdict]} />
            </View>
          ))}
        </Card>

        <Card style={styles.facts}>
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
                  {d.alwaysAvoided.map((a) => a.charAt(0).toLowerCase() + a.slice(1)).join(' and ')}
                  , whatever the settings.
                </AppText>
              ))}
          </Card>
        )}

        <Card style={styles.facts}>
          <AppText variant="heading" accessibilityRole="header">
            For this product
          </AppText>
          <AppText variant="bodySmall" color={colors.textBody}>
            {settled
              ? `A verified rule settles where it comes from in ${productName}.`
              : `No verified rule for ${productName} yet.`}
          </AppText>
        </Card>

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
      </ScrollView>
    </SafeAreaView>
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
  flex: {
    flex: 1,
  },
  aliases: {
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
