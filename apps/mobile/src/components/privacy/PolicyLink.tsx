import { Linking, Pressable, StyleSheet } from 'react-native';

import { PRIVACY_POLICY_URL } from '../../privacy/policy';
import { colors, minTouchTarget } from '../../theme/tokens';
import { AppText } from '../AppText';

/** Opens the privacy policy in the browser. Nothing shows until the policy has an address. */
export function PolicyLink() {
  const url = PRIVACY_POLICY_URL;
  if (url === null) return null;
  return (
    <Pressable
      onPress={() => void Linking.openURL(url)}
      accessibilityRole="link"
      style={styles.link}
    >
      <AppText variant="buttonSmall" color={colors.accent}>
        Read the privacy policy
      </AppText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  link: {
    minHeight: minTouchTarget,
    alignSelf: 'flex-start',
    justifyContent: 'center',
  },
});
