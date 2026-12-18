/** The mockup's building blocks for settings screens: cards, switch rows, segments and buttons. */
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Switch, View, type StyleProp, type ViewStyle } from 'react-native';

import { colors, minTouchTarget, radii, spacing } from '../theme/tokens';
import { AppText } from './AppText';
import { Icon } from './Icon';

/** A white card with a border, like each diet's settings. */
export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

/** A setting's label and its switch, with a line above. */
export function SettingRow({
  label,
  value,
  onChange,
}: {
  label: string;
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <View style={styles.settingRow}>
      <AppText variant="setting" style={styles.settingLabel}>
        {label}
      </AppText>
      <Switch
        value={value}
        onValueChange={onChange}
        accessibilityLabel={label}
        trackColor={{ false: colors.switchOff, true: colors.accent }}
        ios_backgroundColor={colors.switchOff}
      />
    </View>
  );
}

/** A row of buttons where one is chosen, like Standard and Strict. `value` can be none of them. */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
}: {
  options: { value: T; label: string }[];
  value: T | null;
  onChange: (value: T) => void;
}) {
  return (
    <View style={styles.segments}>
      {options.map((o) => {
        const selected = o.value === value;
        return (
          <Pressable
            key={o.value}
            onPress={() => onChange(o.value)}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            style={[styles.segment, selected && styles.segmentSelected]}
          >
            <AppText variant="segment" color={selected ? colors.text : colors.textMuted}>
              {o.label}
            </AppText>
          </Pressable>
        );
      })}
    </View>
  );
}

/** A card that's ticked or not, like each diet under "Check products for". */
export function CheckboxCard({
  title,
  subtitle,
  checked,
  onPress,
}: {
  title: string;
  subtitle?: string;
  checked: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      style={[styles.checkboxCard, checked && styles.checkboxCardChecked]}
    >
      <View style={[styles.checkbox, checked && styles.checkboxChecked]}>
        {checked && <Icon name="check" size={14} color={colors.onAccent} strokeWidth={3} />}
      </View>
      <View style={styles.checkboxText}>
        <AppText variant="itemTitle">{title}</AppText>
        {subtitle !== undefined && (
          <AppText variant="caption" color={colors.textMuted}>
            {subtitle}
          </AppText>
        )}
      </View>
    </Pressable>
  );
}

/** One of a set of cards where one is chosen, like each answer in "Where does this ingredient come from?". */
export function RadioCard({
  title,
  subtitle,
  selected,
  onPress,
}: {
  title: string;
  subtitle?: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      style={[styles.checkboxCard, selected && styles.checkboxCardChecked]}
    >
      <View style={[styles.radio, selected && styles.radioSelected]}>
        {selected && <View style={styles.radioDot} />}
      </View>
      <View style={styles.checkboxText}>
        <AppText variant="itemTitle">{title}</AppText>
        {subtitle !== undefined && (
          <AppText variant="caption" color={colors.textMuted}>
            {subtitle}
          </AppText>
        )}
      </View>
    </Pressable>
  );
}

/** The screen's main action, like "Start scanning". Red when it deletes something for good. */
export function PrimaryButton({
  label,
  onPress,
  disabled = false,
  destructive = false,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  destructive?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      style={({ pressed }) => [
        styles.primary,
        destructive && styles.destructive,
        pressed && (destructive ? styles.destructivePressed : styles.primaryPressed),
        disabled && styles.primaryDisabled,
      ]}
    >
      <AppText variant="button" color={disabled ? colors.textMuted : colors.onAccent}>
        {label}
      </AppText>
    </Pressable>
  );
}

/** A lesser action beside or under the main one, like "Try again" or "Type the list". */
export function SecondaryButton({
  label,
  onPress,
  disabled = false,
  accessibilityLabel,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  /** What VoiceOver says, when the label alone is too short, like "Bigger". */
  accessibilityLabel?: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      style={({ pressed }) => [styles.secondary, pressed && styles.secondaryPressed]}
    >
      <AppText variant="buttonSmall" color={disabled ? colors.textMuted : colors.accent}>
        {label}
      </AppText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    padding: 16,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.card,
  },
  settingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.lg,
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: colors.divider,
  },
  settingLabel: {
    flex: 1,
  },
  segments: {
    flexDirection: 'row',
    gap: spacing.xs,
    padding: spacing.xs,
    backgroundColor: colors.sunken,
    borderRadius: radii.button,
  },
  segment: {
    flex: 1,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 9,
  },
  segmentSelected: {
    backgroundColor: colors.surface,
    shadowColor: colors.shadow,
    shadowOpacity: 0.14,
    shadowRadius: 2,
    shadowOffset: { width: 0, height: 1 },
  },
  checkboxCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.lg,
    paddingVertical: spacing.lg,
    paddingHorizontal: spacing.card,
    backgroundColor: colors.surface,
    borderWidth: 2,
    borderColor: colors.border,
    borderRadius: radii.tile,
  },
  checkboxCardChecked: {
    borderColor: colors.accent,
  },
  checkbox: {
    width: 20,
    height: 20,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: colors.textMuted,
    borderRadius: 5,
  },
  checkboxChecked: {
    backgroundColor: colors.accent,
    borderColor: colors.accent,
  },
  radio: {
    width: 20,
    height: 20,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: colors.textMuted,
    borderRadius: 10,
  },
  radioSelected: {
    borderColor: colors.accent,
  },
  radioDot: {
    width: 10,
    height: 10,
    backgroundColor: colors.accent,
    borderRadius: 5,
  },
  checkboxText: {
    flex: 1,
    gap: 2,
  },
  primary: {
    minHeight: 50,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.card,
    backgroundColor: colors.accent,
    borderRadius: radii.button,
  },
  primaryPressed: {
    backgroundColor: colors.accentPressed,
  },
  destructive: {
    backgroundColor: colors.danger,
  },
  destructivePressed: {
    backgroundColor: colors.dangerPressed,
  },
  primaryDisabled: {
    backgroundColor: colors.sunken,
  },
  secondary: {
    minHeight: minTouchTarget,
    justifyContent: 'center',
    alignSelf: 'flex-start',
    paddingHorizontal: spacing.card,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
  secondaryPressed: {
    backgroundColor: colors.background,
  },
});

/** For buttons smaller than a touch target, like the 36-point remove button. */
export function hitSlopFor(size: number) {
  const extra = Math.max(0, (minTouchTarget - size) / 2);
  return { top: extra, bottom: extra, left: extra, right: extra };
}
