import { StyleSheet, View } from 'react-native';

import { AI_NOTICE, noticeTitle, type AiChoice } from '../../privacy/ai-permission';
import { colors, spacing } from '../../theme/tokens';
import { AppText } from '../AppText';
import { Card, PrimaryButton, SecondaryButton } from '../controls';
import { PolicyLink } from './PolicyLink';

/**
 * Asks whether Claude may read what the shopper is about to send, in place of sending it: who gets
 * it, what they get and why, with a yes and a no. Nothing goes out until they say yes.
 */
export function AiNotice({
  choice,
  allowLabel,
  declineLabel,
  onAnswer,
}: {
  choice: AiChoice;
  /** What a yes does now, like "Allow and read the photo". */
  allowLabel: string;
  declineLabel: string;
  onAnswer: (allowed: boolean) => void;
}) {
  return (
    <Card style={styles.card}>
      <AppText variant="cardTitle" accessibilityRole="header">
        {noticeTitle(choice)}
      </AppText>
      <NoticeText />
      <AppText variant="bodySmall" color={colors.textBody}>
        {AI_NOTICE.ifNot}
      </AppText>
      <PolicyLink />
      <View style={styles.buttons}>
        <PrimaryButton label={allowLabel} onPress={() => onAnswer(true)} />
        <SecondaryButton label={declineLabel} onPress={() => onAnswer(false)} />
      </View>
    </Card>
  );
}

/** What the shopper agrees to, word for word the same wherever they can say yes. */
export function NoticeText() {
  return AI_NOTICE.paragraphs.map((paragraph) => (
    <AppText key={paragraph} variant="bodySmall" color={colors.textBody}>
      {paragraph}
    </AppText>
  ));
}

const styles = StyleSheet.create({
  card: {
    gap: spacing.md,
  },
  buttons: {
    gap: spacing.md,
  },
});
