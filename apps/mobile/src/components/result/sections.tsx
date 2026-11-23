/** The sections of the result screen, from the mockup, top to bottom. */
import type { Verdict } from '@isitfoods/engine';
import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import { useState } from 'react';
import { Linking, Pressable, StyleSheet, View } from 'react-native';

import type { EmailDraft, Mark, Segment, SettleStep, WhyItem } from '../../result/explain';
import {
  allowedByOverride,
  CHECKED_BY_US,
  itemReason,
  MAY_CONTAIN_NOTE,
} from '../../result/explain';
import type { ProductLookup } from '../../scan/lookup';
import { claimLabels } from '../../scan/claims';
import {
  checkLabelNote,
  displayName,
  printedBarcode,
  productName,
  sourceLine,
} from '../../scan/product';
import {
  colors,
  fonts,
  minTouchTarget,
  radii,
  spacing,
  verdictLabels,
  verdictTones,
  verifiedTone,
  type Tone,
} from '../../theme/tokens';
import { AppText } from '../AppText';
import { ClaimTags } from '../ClaimTags';
import { Card } from '../controls';
import { Icon, type IconName } from '../Icon';
import { ProductPhoto } from '../ProductPhoto';
import { ToneChip } from '../ToneChip';

export const VERDICT_ICONS: Record<Verdict, IconName> = {
  yes: 'verdict-yes',
  cant_confirm: 'verdict-cant-confirm',
  incomplete: 'verdict-incomplete',
  no: 'verdict-no',
};

function toneFor(mark: Mark): Tone {
  return mark === 'verified' ? verifiedTone : verdictTones[mark];
}

function labelFor(mark: Mark): string {
  return mark === 'verified' ? CHECKED_BY_US : verdictLabels[mark];
}

/**
 * Back to the scan screen already open under the result, in Ingredients mode for this product, so
 * a trusted read can be saved for its barcode once the shopper confirms it. Each tap sends a new `at`, so it switches modes again
 * even for the same product.
 */
export function photographLabel(barcode?: string) {
  router.dismissTo({
    pathname: '/',
    params: { mode: 'label', ...(barcode ? { barcode } : {}), at: String(Date.now()) },
  });
}

/**
 * "Type the list instead": the label screen, where a typed or pasted list is checked on the phone,
 * so it works without a connection too. A typed list isn't saved.
 */
export function TypeListLink({ barcode }: { barcode?: string }) {
  return (
    <Pressable
      onPress={() =>
        router.push({
          pathname: '/label',
          params: { mode: 'type', ...(barcode ? { barcode } : {}) },
        })
      }
      accessibilityRole="link"
      style={styles.typeLink}
    >
      <AppText variant="listItem" color={colors.accent}>
        Type the list instead
      </AppText>
    </Pressable>
  );
}

/** "Photograph the ingredients", for a product with no list to check yet. */
export function PhotographLabelButton({ barcode }: { barcode?: string }) {
  return (
    <Pressable
      onPress={() => photographLabel(barcode)}
      accessibilityRole="button"
      accessibilityHint="Opens the camera to photograph the ingredient list"
      style={({ pressed }) => [styles.photographButton, pressed && styles.photographPressed]}
    >
      <AppText variant="button" color={colors.onAccent}>
        Photograph the ingredients
      </AppText>
    </Pressable>
  );
}

/**
 * The product, and where its ingredients came from, with "Check the label", which opens the
 * camera to photograph this product's ingredient list.
 */
export function ProductCard({ lookup }: { lookup: ProductLookup }) {
  const product = lookup.product!;
  const details = [product.brand && displayName(product.brand), product.size].filter(Boolean);
  const ingredients = lookup.ingredients;
  const note = checkLabelNote(lookup.checkLabelReasons);

  return (
    <Card style={styles.productCard}>
      <View style={styles.productRow}>
        <ProductPhoto
          photo={lookup.photo}
          width={64}
          height={80}
          radius={radii.control}
          hideEmpty
        />
        <View style={styles.titleBlock}>
          <AppText variant="productName">{productName(product.name, product.brand)}</AppText>
          {details.length > 0 && (
            <AppText variant="bodySmall" color={colors.textMuted}>
              {details.join(' · ')}
            </AppText>
          )}
          <ClaimTags labels={claimLabels(product.claims, product.name)} />
          <AppText variant="caption" color={colors.textMuted}>
            Barcode {printedBarcode(lookup.barcode)}
          </AppText>
        </View>
      </View>
      {ingredients && (
        <View style={styles.source}>
          <View style={styles.sourceRow}>
            <View style={styles.sourceText}>
              <AppText variant="captionStrong">{sourceLine(ingredients)}</AppText>
              {note !== null && (
                <AppText variant="fine" color={colors.textMuted}>
                  {note}
                </AppText>
              )}
            </View>
            {lookup.checkLabel && (
              <Pressable
                onPress={() => photographLabel(lookup.barcode)}
                accessibilityRole="button"
                accessibilityHint="Opens the camera to photograph the ingredient list"
                style={styles.checkButton}
              >
                <AppText variant="buttonSmall" color={colors.accent}>
                  Check the label
                </AppText>
              </Pressable>
            )}
          </View>
        </View>
      )}
    </Card>
  );
}

const TREAT_AS_NO = 'Your settings treat “Can’t confirm” as No.';

/** The verdict for the chosen diet, in its color, with what needs attention under the title. */
export function VerdictCard({
  verdict,
  title,
  summary,
  treatAsNo,
  count,
  spokenDiet,
}: {
  verdict: Verdict;
  title: string;
  summary: string;
  treatAsNo: boolean;
  /** What needs attention, such as "3 things to check" (step 4.8c). */
  count?: string;
  /**
   * The diet VoiceOver names first, when the title may not ("Can't check every ingredient"),
   * because the diet is only shown on its tab.
   */
  spokenDiet?: string;
}) {
  const tone = verdictTones[verdict];
  const showTreatAsNo = verdict === 'cant_confirm' && treatAsNo;
  const spokenTitle = spokenDiet === undefined ? title : `${spokenDiet}: ${title}`;
  const spoken = [spokenTitle, count, summary, showTreatAsNo ? TREAT_AS_NO : undefined]
    .filter((s) => s !== undefined)
    .map((s) => (/[.!?]$/.test(s) ? s : `${s}.`))
    .join(' ');
  return (
    <View
      style={[styles.verdictCard, { backgroundColor: tone.background }]}
      accessible
      accessibilityLabel={spoken}
    >
      <View style={styles.verdictTitle}>
        <Icon name={VERDICT_ICONS[verdict]} size={32} color={tone.text} strokeWidth={2.2} />
        <View style={styles.flex}>
          <AppText variant="verdictTitle" color={tone.text}>
            {title}
          </AppText>
          {count !== undefined && (
            <AppText variant="itemTitle" color={tone.text}>
              {count}
            </AppText>
          )}
        </View>
      </View>
      <AppText variant="body" color={tone.text}>
        {summary}
      </AppText>
      {showTreatAsNo && (
        <AppText variant="captionStrong" color={tone.text}>
          {TREAT_AS_NO}
        </AppText>
      )}
    </View>
  );
}

/**
 * The label's "May contain" warnings, as printed, after the ingredient list (step 4.8c): they're
 * the least important part, since they never change the verdict, and the note says so. The same
 * on every diet's tab.
 */
export function MayContainNote({ items }: { items: string[] }) {
  return (
    <View style={styles.note} accessible>
      <AppText variant="bodySmall" color={colors.text}>
        <AppText variant="bodySmall" color={colors.text} style={styles.strong}>
          May contain:
        </AppText>{' '}
        {items.join(', ')}
      </AppText>
      <AppText variant="caption" color={colors.textMuted}>
        {MAY_CONTAIN_NOTE}
      </AppText>
    </View>
  );
}

/** "What would settle it", with the email to the brand. */
export function SettleCard({
  steps,
  draft,
  brand,
}: {
  steps: SettleStep[];
  draft: EmailDraft | null;
  brand: string;
}) {
  const [showDraft, setShowDraft] = useState(false);
  const [copied, setCopied] = useState(false);
  const text = draft ? `Subject: ${draft.subject}\n\n${draft.body}` : '';

  return (
    <Card style={styles.gapCard}>
      <AppText variant="heading" accessibilityRole="header">
        What would settle it
      </AppText>
      {steps.map((s) => (
        <AppText key={s.name} variant="bodySmall" color={colors.textBody}>
          <AppText variant="bodySmall" color={colors.text} style={styles.strong}>
            {s.name}:
          </AppText>{' '}
          {s.howToResolve}
        </AppText>
      ))}
      {draft && (
        <Pressable
          onPress={() => {
            setShowDraft((s) => !s);
            setCopied(false);
          }}
          accessibilityRole="button"
          accessibilityState={{ expanded: showDraft }}
          style={styles.primaryButton}
        >
          <AppText variant="button" color={colors.onAccent}>
            {showDraft ? 'Hide the email' : `Draft an email to ${brand}`}
          </AppText>
        </Pressable>
      )}
      {draft && showDraft && (
        <View style={styles.draft}>
          <AppText variant="caption" color={colors.text}>
            <AppText variant="caption" color={colors.textMuted}>
              To:
            </AppText>{' '}
            {brand} consumer affairs. Their address is usually on the package or website.
          </AppText>
          <AppText variant="caption" color={colors.text}>
            <AppText variant="caption" color={colors.textMuted}>
              Subject:
            </AppText>{' '}
            {draft.subject}
          </AppText>
          <AppText variant="caption" color={colors.textBody} selectable>
            {draft.body}
          </AppText>
          <View style={styles.draftButtons}>
            <Pressable
              onPress={() => {
                void Clipboard.setStringAsync(text).then(() => setCopied(true));
              }}
              accessibilityRole="button"
              style={styles.secondaryButton}
            >
              <AppText variant="buttonSmall">{copied ? 'Copied' : 'Copy text'}</AppText>
            </Pressable>
            <Pressable
              onPress={() => {
                const url = `mailto:?subject=${encodeURIComponent(draft.subject)}&body=${encodeURIComponent(draft.body)}`;
                Linking.openURL(url).catch(() => {});
              }}
              accessibilityRole="button"
              style={styles.secondaryButton}
            >
              <AppText variant="buttonSmall">Open in Mail</AppText>
            </Pressable>
          </View>
        </View>
      )}
    </Card>
  );
}

/** "Why": each ingredient behind the verdict, opening its detail. */
/** The reasons, each linking to its ingredient's page when there's a product to link from. */
export function WhyList({ items, barcode }: { items: WhyItem[]; barcode?: string }) {
  return (
    <View style={styles.gap}>
      <AppText variant="heading" accessibilityRole="header">
        Why
      </AppText>
      {items.map((item, i) => {
        const entry = barcode === undefined ? undefined : item.entries[0]?.ingredient.id;
        const name = item.partOf ? `${item.name} (in ${item.partOf})` : item.name;
        // A Yes is in the list only because the shopper's override allowed it, or a verified
        // rule settled it.
        const label =
          item.verdict !== 'yes'
            ? verdictLabels[item.verdict]
            : allowedByOverride(item)
              ? 'Your override'
              : CHECKED_BY_US;
        const tone = item.verdict === 'yes' ? verifiedTone : verdictTones[item.verdict];
        const content = (
          <>
            <View style={styles.flex}>
              <View style={styles.whyTitle}>
                <AppText variant="itemTitle">{name}</AppText>
                <ToneChip label={label} tone={tone} />
              </View>
              <AppText variant="caption" color={colors.textMuted}>
                {itemReason(item)}
              </AppText>
            </View>
            {entry !== undefined && <Icon name="forward" size={18} color={colors.textMuted} />}
          </>
        );
        return entry !== undefined ? (
          <Pressable
            key={`${item.name}-${i}`}
            onPress={() => router.push(`/result/${barcode}/${entry}`)}
            accessibilityRole="button"
            style={({ pressed }) => [styles.whyRow, pressed && styles.pressed]}
          >
            {content}
          </Pressable>
        ) : (
          <View key={`${item.name}-${i}`} style={styles.whyRow}>
            {content}
          </View>
        );
      })}
    </View>
  );
}

/** The ingredient list as printed, with the ingredients behind the verdict colored. */
export function IngredientList({ segments }: { segments: Segment[] }) {
  const marks = [...new Set(segments.flatMap((s) => (s.mark ? [s.mark] : [])))];
  return (
    <Card style={styles.gapCard}>
      <AppText variant="heading" accessibilityRole="header">
        Ingredients
      </AppText>
      <AppText variant="label" color={colors.textBody} selectable>
        {segments.map((s, i) =>
          s.mark ? (
            <AppText
              key={i}
              variant="label"
              color={toneFor(s.mark).text}
              style={[styles.highlight, { backgroundColor: toneFor(s.mark).background }]}
            >
              {s.text}
            </AppText>
          ) : (
            s.text
          ),
        )}
      </AppText>
      {marks.length > 0 && (
        <View style={styles.legend}>
          {marks.map((m) => (
            <View key={m} style={[styles.legendChip, { backgroundColor: toneFor(m).background }]}>
              <AppText variant="chip" color={toneFor(m).text}>
                {labelFor(m)}
              </AppText>
            </View>
          ))}
        </View>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  gap: {
    gap: spacing.md,
  },
  gapCard: {
    gap: 10,
  },
  strong: {
    fontFamily: fonts.semibold,
  },
  productCard: {
    gap: spacing.lg,
    padding: spacing.card,
  },
  productRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.lg,
  },
  titleBlock: {
    flex: 1,
    gap: 3,
  },
  source: {
    gap: spacing.md,
    paddingVertical: 10,
    paddingHorizontal: spacing.lg,
    backgroundColor: colors.background,
    borderRadius: radii.button,
  },
  sourceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  sourceText: {
    flex: 1,
    gap: 2,
  },
  checkButton: {
    minHeight: 36,
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
  verdictCard: {
    gap: spacing.md,
    padding: 16,
    borderRadius: radii.card,
  },
  verdictTitle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  note: {
    gap: spacing.xs,
    paddingVertical: spacing.lg,
    paddingHorizontal: spacing.card,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.tile,
  },
  primaryButton: {
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.card,
    backgroundColor: colors.accent,
    borderRadius: radii.button,
  },
  draft: {
    gap: spacing.md,
    padding: spacing.lg,
    backgroundColor: colors.background,
    borderRadius: radii.button,
  },
  draftButtons: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.md,
    paddingTop: spacing.xs,
  },
  typeLink: {
    minHeight: minTouchTarget,
    alignSelf: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
  },
  photographButton: {
    minHeight: 50,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.card,
    backgroundColor: colors.accent,
    borderRadius: radii.button,
  },
  photographPressed: {
    backgroundColor: colors.accentPressed,
  },
  secondaryButton: {
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: spacing.card,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
  whyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.lg,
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
  whyTitle: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.md,
    marginBottom: spacing.sm,
  },
  highlight: {
    fontFamily: fonts.monoMedium,
  },
  legend: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    paddingTop: 2,
  },
  legendChip: {
    paddingVertical: 2,
    paddingHorizontal: spacing.md,
    borderRadius: radii.highlight,
  },
});
