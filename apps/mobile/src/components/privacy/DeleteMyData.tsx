import { useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, StyleSheet, View } from 'react-native';

import { api } from '../../api/client';
import {
  CLEAR_PHONE,
  DELETE_QUESTION,
  DELETING,
  deleteMyData,
  type Ended,
} from '../../privacy/delete-data';
import { useStartOver } from '../../privacy/StartOverProvider';
import { colors, spacing, verdictTones } from '../../theme/tokens';
import { AppText } from '../AppText';
import { PrimaryButton, SecondaryButton } from '../controls';

type Stage =
  { kind: 'idle' } | { kind: 'asking' } | { kind: 'deleting' } | { kind: 'ended'; ended: Ended };

/**
 * Deletes what our server has from this shopper, after saying what goes and what stays. It says it's
 * done only when the server has said so, and otherwise offers to try again. Once it's done, the app
 * starts over on the phone, and the first-run screen takes over and says so. Without an ID, or when
 * the server no longer accepts it, it offers to clear only the phone.
 */
export function DeleteMyData({
  id,
}: {
  /**
   * The id on screen, which is the one deleted: null when the phone hasn't one, undefined until
   * it's been read.
   */
  id: string | null | undefined;
}) {
  const [stage, setStage] = useState<Stage>({ kind: 'idle' });
  const { startOver } = useStartOver();

  const deleteAll = async (shopper: string) => {
    setStage({ kind: 'deleting' });
    AccessibilityInfo.announceForAccessibility(DELETING);
    const ended = await deleteMyData(
      shopper,
      (id) => api.deleteShopper(id),
      () => startOver('deleted'),
    );
    setStage({ kind: 'ended', ended });
    AccessibilityInfo.announceForAccessibility(`${ended.outcome.title}. ${ended.outcome.detail}`);
  };

  if (stage.kind === 'deleting') {
    return (
      <View style={styles.progress}>
        <ActivityIndicator color={colors.textMuted} />
        <AppText variant="bodySmall" color={colors.textBody} style={styles.progressText}>
          {DELETING}
        </AppText>
      </View>
    );
  }

  if (stage.kind === 'ended') {
    const { outcome, again, offerClearing } = stage.ended;
    return (
      <View style={styles.part}>
        <AppText
          variant="heading"
          color={again ? verdictTones.no.text : colors.text}
          accessibilityRole="header"
        >
          {outcome.title}
        </AppText>
        <AppText variant="bodySmall" color={colors.textBody}>
          {outcome.detail}
        </AppText>
        {again && typeof id === 'string' && (
          <PrimaryButton label="Try again" destructive onPress={() => void deleteAll(id)} />
        )}
        {offerClearing && (
          <PrimaryButton label={CLEAR_PHONE.also} destructive onPress={() => startOver('phone')} />
        )}
      </View>
    );
  }

  if (id === undefined) return null;

  if (stage.kind === 'idle') {
    return (
      <SecondaryButton
        label={id === null ? CLEAR_PHONE.yes : DELETE_QUESTION.yes}
        onPress={() => setStage({ kind: 'asking' })}
      />
    );
  }

  // No ID, so nothing on our server to delete: only the phone.
  if (id === null) {
    return (
      <View style={styles.part}>
        <AppText variant="heading" accessibilityRole="header">
          {CLEAR_PHONE.title}
        </AppText>
        <AppText variant="bodySmall" color={colors.textBody}>
          {CLEAR_PHONE.detail}
        </AppText>
        <PrimaryButton label={CLEAR_PHONE.yes} destructive onPress={() => startOver('phone')} />
        <SecondaryButton label={CLEAR_PHONE.no} onPress={() => setStage({ kind: 'idle' })} />
      </View>
    );
  }

  return (
    <View style={styles.part}>
      <AppText variant="heading" accessibilityRole="header">
        {DELETE_QUESTION.title}
      </AppText>
      <Items {...DELETE_QUESTION.goes} />
      <Items {...DELETE_QUESTION.stays} />
      <AppText variant="bodySmall" color={colors.textBody}>
        {DELETE_QUESTION.after}
      </AppText>
      <PrimaryButton label={DELETE_QUESTION.yes} destructive onPress={() => void deleteAll(id)} />
      <SecondaryButton label={DELETE_QUESTION.no} onPress={() => setStage({ kind: 'idle' })} />
    </View>
  );
}

function Items({ heading, items }: { heading: string; items: readonly string[] }) {
  return (
    <View style={styles.items}>
      <AppText variant="fieldLabel">{heading}</AppText>
      {items.map((item) => (
        <View key={item} style={styles.item}>
          <AppText variant="bodySmall" color={colors.textBody} importantForAccessibility="no">
            •
          </AppText>
          <AppText variant="bodySmall" color={colors.textBody} style={styles.itemText}>
            {item}
          </AppText>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  part: {
    gap: spacing.lg,
    paddingTop: spacing.lg,
    borderTopWidth: 1,
    borderTopColor: colors.divider,
  },
  items: {
    gap: spacing.xs,
  },
  item: {
    flexDirection: 'row',
    gap: spacing.md,
  },
  itemText: {
    flex: 1,
  },
  progress: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  progressText: {
    flex: 1,
  },
});
