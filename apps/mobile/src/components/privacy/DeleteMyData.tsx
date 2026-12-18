import { useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, StyleSheet, View } from 'react-native';

import { api } from '../../api/client';
import { DELETE_QUESTION, DELETING, deleteMyData, type Outcome } from '../../privacy/delete-data';
import { useStartOver } from '../../privacy/StartOverProvider';
import { colors, spacing, verdictTones } from '../../theme/tokens';
import { AppText } from '../AppText';
import { PrimaryButton, SecondaryButton } from '../controls';

type Stage =
  | { kind: 'idle' }
  | { kind: 'asking' }
  | { kind: 'deleting' }
  | { kind: 'ended'; outcome: Outcome; again: boolean };

/**
 * Deletes what our server has from this shopper, after saying what goes and what stays. It says it's
 * done only when the server has said so, and otherwise offers to try again. Once it's done, the app
 * starts over on the phone, and the first-run screen takes over and says so.
 */
export function DeleteMyData({
  id,
}: {
  /** The id on screen, which is the one deleted, or null when the phone hasn't one yet. */
  id: string | null;
}) {
  const [stage, setStage] = useState<Stage>({ kind: 'idle' });
  const { startOver } = useStartOver();

  const end = (outcome: Outcome, again = false) => {
    setStage({ kind: 'ended', outcome, again });
    AccessibilityInfo.announceForAccessibility(`${outcome.title}. ${outcome.detail}`);
  };

  const deleteAll = async (shopper: string) => {
    setStage({ kind: 'deleting' });
    AccessibilityInfo.announceForAccessibility(DELETING);
    const ended = await deleteMyData(() => api.deleteShopper(shopper));
    end(ended.outcome, ended.again);
    if (ended.startOver) startOver();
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
    return (
      <View style={styles.part}>
        <AppText
          variant="heading"
          color={stage.again ? verdictTones.no.text : colors.text}
          accessibilityRole="header"
        >
          {stage.outcome.title}
        </AppText>
        <AppText variant="bodySmall" color={colors.textBody}>
          {stage.outcome.detail}
        </AppText>
        {stage.again && id !== null && (
          <PrimaryButton label="Try again" destructive onPress={() => void deleteAll(id)} />
        )}
      </View>
    );
  }

  if (id === null) return null;

  if (stage.kind === 'idle') {
    return (
      <SecondaryButton label={DELETE_QUESTION.yes} onPress={() => setStage({ kind: 'asking' })} />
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
