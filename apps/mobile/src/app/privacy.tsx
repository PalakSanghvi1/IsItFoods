import * as Clipboard from 'expo-clipboard';
import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { api } from '../api/client';
import { AppText } from '../components/AppText';
import { Card, SecondaryButton, SettingRow } from '../components/controls';
import { NoticeText } from '../components/privacy/AiNotice';
import { DeleteMyData } from '../components/privacy/DeleteMyData';
import { PolicyLink } from '../components/privacy/PolicyLink';
import { ScreenHeader } from '../components/ScreenHeader';
import { TURNING_OFF_NOTE } from '../privacy/ai-permission';
import { useAiPermission } from '../privacy/AiPermissionProvider';
import { colors, spacing, verdictTones } from '../theme/tokens';

/**
 * Privacy, from My diets: whether Claude may read what the shopper sends, what stays on the phone,
 * deleting what we have from them, and the id to give us when asking to see it.
 */
export default function PrivacyScreen() {
  const { choice, answer, notSaved } = useAiPermission();
  const [id, setId] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let shown = true;
    void api.shopperId().then((value) => {
      if (shown) setId(value);
    });
    return () => {
      shown = false;
    };
  }, []);

  /** Carries on as someone new. Without a connection, the next call signs in instead. */
  const startAgain = async () => {
    setId(null);
    setCopied(false);
    await api.signIn().catch(() => {});
    setId(await api.shopperId());
  };

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'left', 'right']}>
      <ScreenHeader title="Privacy" backLabel="Back to My diets" />
      <ScrollView contentContainerStyle={styles.content}>
        <Card style={styles.card}>
          <AppText variant="cardTitle" accessibilityRole="header">
            Claude and what you send
          </AppText>
          <NoticeText />
          <SettingRow
            label="Let Claude read what I send"
            value={choice === 'allowed'}
            onChange={(allowed) => void answer(allowed)}
          />
          <AppText variant="caption" color={colors.textMuted}>
            {TURNING_OFF_NOTE}
          </AppText>
          {notSaved && (
            <AppText variant="captionStrong" color={verdictTones.no.text} accessibilityRole="alert">
              Your answer counts for now, but it couldn’t be saved on this phone. Check it the next
              time you open the app.
            </AppText>
          )}
        </Card>

        <Card style={styles.card}>
          <AppText variant="cardTitle" accessibilityRole="header">
            What stays on this phone
          </AppText>
          <AppText variant="bodySmall" color={colors.textBody}>
            Your diets, settings, overrides and recent scans, and any list you type. Deleting the
            app deletes them.
          </AppText>
        </Card>

        <Card style={styles.card}>
          <AppText variant="cardTitle" accessibilityRole="header">
            What we have from you
          </AppText>
          <AppText variant="bodySmall" color={colors.textBody}>
            Our server knows this phone by a random ID. To see what we have from you, send us the
            ID. The privacy policy says where. If you want your data deleted, do it here before you
            delete the app, because we can’t tell which data is yours without the ID.
          </AppText>
          {id === null ? (
            <AppText variant="bodySmall" color={colors.textMuted}>
              This phone doesn’t have an ID yet. It gets one when it first connects.
            </AppText>
          ) : (
            <>
              <AppText variant="label" selectable>
                {id}
              </AppText>
              <SecondaryButton
                label={copied ? 'Copied' : 'Copy the ID'}
                onPress={() => {
                  void Clipboard.setStringAsync(id).then(() => setCopied(true));
                }}
              />
            </>
          )}
          <PolicyLink />
          <DeleteMyData id={id} onDeleted={startAgain} />
        </Card>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.background,
  },
  content: {
    gap: spacing.section,
    paddingTop: spacing.xs,
    paddingHorizontal: spacing.gutter,
    paddingBottom: 28,
  },
  card: {
    gap: spacing.md,
  },
});
