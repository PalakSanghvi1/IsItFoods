import type { Verdict } from '@isitfoods/engine';
import { Pressable, StyleSheet, View } from 'react-native';

import {
  colors,
  minTouchTarget,
  radii,
  spacing,
  verdictLabels,
  verdictTones,
} from '../../theme/tokens';
import { AppText } from '../AppText';
import { Icon } from '../Icon';
import { VERDICT_ICONS } from './sections';

export interface DietTab {
  dietId: string;
  /** The diet as the app names it, e.g. "Jain · Standard". */
  name: string;
  verdict: Verdict;
}

/**
 * A tab for each checked diet over a result, each showing its verdict, so every diet reads at a
 * glance (build plan step 4.8c). The mockup's segmented track, with the verdict's icon and word
 * under each diet's name. A tab is one stop for VoiceOver: "Vegan: Can't confirm".
 */
export function DietTabs({
  tabs,
  value,
  onChange,
}: {
  tabs: DietTab[];
  value: string;
  onChange: (dietId: string) => void;
}) {
  return (
    <View style={styles.track} accessibilityRole="tablist">
      {tabs.map((tab) => {
        const selected = tab.dietId === value;
        const tone = verdictTones[tab.verdict];
        const label = verdictLabels[tab.verdict];
        return (
          <Pressable
            key={tab.dietId}
            onPress={() => onChange(tab.dietId)}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            accessibilityLabel={`${tab.name}: ${label}`}
            style={[styles.tab, selected && styles.selected]}
          >
            <AppText
              variant="segment"
              color={selected ? colors.text : colors.textMuted}
              style={styles.name}
            >
              {tab.name}
            </AppText>
            <View style={[styles.verdict, { backgroundColor: tone.background }]}>
              <Icon
                name={VERDICT_ICONS[tab.verdict]}
                size={12}
                color={tone.text}
                strokeWidth={2.5}
              />
              <AppText
                variant="chip"
                color={tone.text}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.8}
                style={styles.verdictText}
              >
                {label}
              </AppText>
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    flexDirection: 'row',
    gap: spacing.xs,
    padding: spacing.xs,
    backgroundColor: colors.sunken,
    borderRadius: radii.button,
  },
  tab: {
    flex: 1,
    minHeight: minTouchTarget + spacing.lg,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.xs,
    borderRadius: radii.control,
  },
  selected: {
    backgroundColor: colors.surface,
    shadowColor: colors.shadow,
    shadowOpacity: 0.14,
    shadowRadius: 2,
    shadowOffset: { width: 0, height: 1 },
  },
  name: {
    textAlign: 'center',
  },
  verdict: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    maxWidth: '100%',
    paddingVertical: 2,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
  },
  verdictText: {
    flexShrink: 1,
  },
});
