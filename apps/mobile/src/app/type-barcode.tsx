import { normalizeBarcode } from '@isitfoods/engine';
import { router } from 'expo-router';
import { useState } from 'react';
import { ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppText } from '../components/AppText';
import { PrimaryButton } from '../components/controls';
import { ScreenHeader } from '../components/ScreenHeader';
import { lookupErrorMessage } from '../scan/messages';
import { useScans } from '../scan/ScansProvider';
import { colors, radii, spacing, textStyles, verdictTones } from '../theme/tokens';

/**
 * Type the numbers under a barcode the camera won't read, from glare or a crumpled package.
 * Searching by product name comes with step 4.7.
 */
export default function TypeBarcodeScreen() {
  const { lookUp } = useScans();
  const [digits, setDigits] = useState('');
  const [looking, setLooking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    const barcode = normalizeBarcode(digits);
    if (!barcode) {
      setError(
        digits.trim() === ''
          ? 'Type the numbers under the barcode first.'
          : 'That isn’t a valid barcode. Check the numbers and try again.',
      );
      return;
    }
    setLooking(true);
    setError(null);
    try {
      await lookUp(digits);
      router.replace(`/result/${barcode}`);
    } catch (e) {
      setError(lookupErrorMessage(e));
      setLooking(false);
    }
  }

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'left', 'right']}>
      <ScreenHeader title="Type the barcode" />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.field}>
          <AppText variant="fieldLabel">Barcode number</AppText>
          <AppText variant="caption" color={colors.textMuted}>
            The 8 to 14 digits printed under the bars.
          </AppText>
          <TextInput
            value={digits}
            onChangeText={(text) => {
              setDigits(text);
              setError(null);
            }}
            onSubmitEditing={() => void submit()}
            accessibilityLabel="Barcode number"
            placeholder="e.g. 0 12345 67890 5"
            placeholderTextColor={colors.textMuted}
            keyboardType="number-pad"
            returnKeyType="search"
            autoFocus
            style={styles.input}
          />
          {error !== null && (
            <AppText variant="captionStrong" color={verdictTones.no.text} accessibilityRole="alert">
              {error}
            </AppText>
          )}
        </View>
        <PrimaryButton
          label={looking ? 'Looking it up…' : 'Look it up'}
          disabled={looking}
          onPress={() => void submit()}
        />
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
    paddingTop: spacing.md,
    paddingHorizontal: spacing.gutter,
    paddingBottom: 28,
  },
  field: {
    gap: spacing.sm,
  },
  input: {
    ...textStyles.input,
    height: 48,
    paddingHorizontal: spacing.card,
    color: colors.text,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.button,
  },
});
