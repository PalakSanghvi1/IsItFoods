import { router } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import { usePreferences } from '../../diets/PreferencesProvider';
import { useKnowledge } from '../../knowledge/KnowledgeProvider';
import { displayName, labelVerdicts, productName, ruleProduct } from '../../scan/product';
import { scanDateLabel, type RecentScan } from '../../scan/recent';
import { useScans } from '../../scan/ScansProvider';
import { colors, radii, spacing, verdictTones } from '../../theme/tokens';
import { AppText } from '../AppText';
import { VerdictChip } from '../VerdictChip';

/** "Recent scans": each product with its verdicts under the shopper's current diets. */
export function RecentScans() {
  const { recent } = useScans();
  const now = new Date();

  return (
    <View style={styles.section}>
      <AppText variant="heading" accessibilityRole="header">
        Recent scans
      </AppText>
      {recent.length === 0 ? (
        <AppText variant="bodySmall" color={colors.textMuted}>
          Products you scan show up here.
        </AppText>
      ) : (
        recent.map((scan) => <RecentScanCard key={scan.lookup.barcode} scan={scan} now={now} />)
      )}
    </View>
  );
}

function RecentScanCard({ scan, now }: { scan: RecentScan; now: Date }) {
  const { prefs } = usePreferences();
  const { kb, rules } = useKnowledge();
  const { product, ingredients, barcode } = scan.lookup;
  const name = product ? productName(product.name, product.brand) : barcode;
  const brand = product?.brand ? displayName(product.brand) : null;
  const when = scanDateLabel(scan.scannedAt, now);
  const results = ingredients
    ? labelVerdicts(ingredients.text, prefs, kb, { rules, product: ruleProduct(barcode, product) })
    : null;

  return (
    <Pressable
      onPress={() => router.push(`/result/${barcode}`)}
      accessibilityRole="button"
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}
    >
      <View style={styles.titleRow}>
        <AppText variant="itemTitle" style={styles.name} numberOfLines={2}>
          {name}
        </AppText>
        <AppText variant="caption" color={colors.textMuted}>
          {brand ? `${brand} · ${when}` : when}
        </AppText>
      </View>
      <View style={styles.chips}>
        {results ? (
          results.map((r) => <VerdictChip key={r.dietId} diet={r.name} verdict={r.verdict} />)
        ) : (
          <View style={[styles.noList, { backgroundColor: verdictTones.incomplete.background }]}>
            <AppText variant="chip" color={verdictTones.incomplete.text}>
              No ingredient list yet
            </AppText>
          </View>
        )}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: spacing.md,
  },
  card: {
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
  titleRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  name: {
    flex: 1,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  noList: {
    paddingVertical: 3,
    paddingHorizontal: spacing.md,
    borderRadius: radii.pill,
  },
});
