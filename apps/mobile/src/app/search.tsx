import { printedBarcode } from '@isitfoods/engine';
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { api } from '../api/client';
import { AppText } from '../components/AppText';
import { ClaimTags } from '../components/ClaimTags';
import { SecondaryButton } from '../components/controls';
import { ProductPhoto } from '../components/ProductPhoto';
import { PhotographLabelButton, TypeListLink } from '../components/result/sections';
import { ScreenHeader } from '../components/ScreenHeader';
import { ToneChip } from '../components/ToneChip';
import { useStartOver } from '../privacy/StartOverProvider';
import { claimLabels } from '../scan/claims';
import { isNoConnection, lookupErrorMessage, searchErrorMessage } from '../scan/messages';
import { photoCredit, PHOTO_LICENSE_URL } from '../scan/photo';
import { displayName, listOrigin, productName } from '../scan/product';
import {
  fromOpenFoodFacts,
  MIN_SEARCH_LENGTH,
  OPEN_DATABASE_LICENSE_URL,
  OPEN_FOOD_FACTS_CREDIT,
  searchProducts,
  typedBarcode,
  type ProductMatch,
} from '../scan/search';
import { useScans } from '../scan/ScansProvider';
import { colors, radii, spacing, textStyles, verdictTones } from '../theme/tokens';

/** How long typing has to pause before searching, so each letter doesn't send a request. */
const PAUSE_MS = 300;

type SearchState =
  | { kind: 'idle' }
  | { kind: 'searching' }
  | { kind: 'done'; matches: ProductMatch[] }
  | { kind: 'error'; message: string };

/**
 * Find a product by name or brand, the fallback when there's no barcode to scan (build plan step
 * 4.7). Typing only the numbers under a barcode offers to look that barcode up instead.
 */
export default function SearchScreen() {
  const { lookUp, saved } = useScans();
  const { watch } = useStartOver();
  const [text, setText] = useState('');
  const [state, setState] = useState<SearchState>({ kind: 'idle' });
  // Each "Try again" runs the same search once more.
  const [attempt, setAttempt] = useState(0);
  const [opening, setOpening] = useState<string | null>(null);
  // Opening a result failed: what to say, and which product, for "Try again".
  const [openError, setOpenError] = useState<{ message: string; code: string } | null>(null);
  // Only the newest search's answer is shown, even if an older one arrives later.
  const latest = useRef(0);
  // Whether a result is being opened, and how many times the text has changed.
  const busy = useRef(false);
  const edits = useRef(0);

  const barcode = typedBarcode(text);
  const searchable = !barcode && text.trim().length >= MIN_SEARCH_LENGTH;

  useEffect(() => {
    // Any change makes an answer still on its way out of date.
    const id = ++latest.current;
    if (!searchable) return;
    const timer = setTimeout(() => {
      setState({ kind: 'searching' });
      searchProducts(api, text)
        .then((matches) => {
          if (id === latest.current) setState({ kind: 'done', matches });
        })
        .catch((error: unknown) => {
          if (id === latest.current) {
            setState({ kind: 'error', message: searchErrorMessage(error) });
          }
        });
    }, PAUSE_MS);
    return () => clearTimeout(timer);
  }, [text, searchable, attempt]);

  async function open(code: string) {
    // One at a time, so two taps can't open two results.
    if (busy.current) return;
    busy.current = true;
    const typed = edits.current;
    // A lookup that answers after "Delete my data" opens nothing over the first-run screen.
    const notStartedOver = watch();
    setOpening(code);
    setOpenError(null);
    try {
      const lookup = await lookUp(code);
      if (lookup && notStartedOver()) router.push(`/result/${lookup.barcode}`);
    } catch (error) {
      // Without a connection, a product the phone already has opens from that copy.
      const copy = isNoConnection(error) && notStartedOver() ? saved(code) : undefined;
      if (copy) router.push(`/result/${copy.barcode}`);
      // Not once the shopper has typed something else: the product may be gone from the list.
      else if (typed === edits.current) setOpenError({ message: lookupErrorMessage(error), code });
    } finally {
      busy.current = false;
      setOpening(null);
    }
  }

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'left', 'right']}>
      <ScreenHeader title="Find a product" />
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
      >
        <View style={styles.field}>
          <AppText variant="fieldLabel">Product name or barcode number</AppText>
          <TextInput
            value={text}
            onChangeText={(t) => {
              setText(t);
              edits.current++;
              setOpenError(null);
              if (t.trim().length < MIN_SEARCH_LENGTH) setState({ kind: 'idle' });
            }}
            accessibilityLabel="Product name or barcode number"
            placeholder="e.g. cheddar crackers"
            placeholderTextColor={colors.textMuted}
            autoFocus
            autoCorrect={false}
            returnKeyType="search"
            clearButtonMode="while-editing"
            style={styles.input}
          />
        </View>

        {openError !== null && (
          <View style={styles.failure}>
            <AppText variant="captionStrong" color={verdictTones.no.text} accessibilityRole="alert">
              {openError.message}
            </AppText>
            <SecondaryButton
              label="Try again"
              disabled={opening !== null}
              onPress={() => void open(openError.code)}
            />
          </View>
        )}

        {barcode ? (
          <ResultRow
            title={`Look up barcode ${barcode}`}
            detail="The numbers under the bars"
            busy={opening === barcode}
            onPress={() => void open(barcode)}
          />
        ) : !searchable ? (
          <AppText variant="bodySmall" color={colors.textMuted}>
            Type at least {MIN_SEARCH_LENGTH} letters of the product’s name or brand, or the numbers
            under its barcode.
          </AppText>
        ) : state.kind === 'searching' || state.kind === 'idle' ? (
          <ActivityIndicator color={colors.textMuted} style={styles.spinner} />
        ) : state.kind === 'error' ? (
          <View style={styles.failure}>
            <AppText variant="captionStrong" color={verdictTones.no.text} accessibilityRole="alert">
              {state.message}
            </AppText>
            <SecondaryButton
              label="Try again"
              onPress={() => {
                setState({ kind: 'searching' });
                setAttempt((a) => a + 1);
              }}
            />
          </View>
        ) : state.matches.length === 0 ? (
          <View style={styles.failure}>
            <AppText variant="bodySmall" color={colors.textMuted}>
              Nothing found for “{text.trim()}”. Try fewer words, or the brand’s name. Or check the
              product from its ingredient list instead.
            </AppText>
            <PhotographLabelButton />
            <TypeListLink />
          </View>
        ) : (
          <View style={styles.results} accessibilityLiveRegion="polite">
            {state.matches.map((m) => (
              <ResultRow
                key={m.barcode}
                title={productName(m.name, m.brand)}
                detail={[m.brand && displayName(m.brand), m.size].filter(Boolean).join(' · ')}
                tags={claimLabels(m.claims, m.name)}
                origin={originLine(m)}
                photo={m.photo}
                noList={!m.hasIngredients}
                busy={opening === m.barcode}
                onPress={() => void open(m.barcode)}
              />
            ))}
            {state.matches.some(fromOpenFoodFacts) && (
              <AppText
                variant="fine"
                color={colors.textMuted}
                accessibilityRole="link"
                onPress={() => void Linking.openURL(OPEN_DATABASE_LICENSE_URL)}
              >
                {OPEN_FOOD_FACTS_CREDIT}
              </AppText>
            )}
            {state.matches.some((m) => m.photo !== null) && (
              <AppText
                variant="fine"
                color={colors.textMuted}
                accessibilityRole="link"
                onPress={() => void Linking.openURL(PHOTO_LICENSE_URL)}
              >
                {photoCredit(state.matches.filter((m) => m.photo !== null).length)}
              </AppText>
            )}
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

/**
 * The barcode number and where the list came from, so the shopper can match the numbers under the
 * bars on their package and see how old a list is: look-alike products often have different lists.
 */
function originLine(m: ProductMatch): string {
  const barcode = `Barcode ${printedBarcode(m.barcode)}`;
  if (!m.source || !m.sourceDate) return barcode;
  const origin = listOrigin(m.source, m.sourceDate);
  return `${barcode} · ${origin.charAt(0).toUpperCase()}${origin.slice(1)}`;
}

function ResultRow({
  title,
  detail,
  origin,
  tags = [],
  photo,
  noList = false,
  busy,
  onPress,
}: {
  title: string;
  detail: string;
  origin?: string;
  /** Claims from the package, such as "Gluten free". */
  tags?: string[];
  /** The package's photo; a product without one shows an empty tile. Leave out for no tile. */
  photo?: string | null;
  noList?: boolean;
  busy: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={busy}
      accessibilityRole="button"
      accessibilityState={{ busy }}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      {photo !== undefined && (
        <ProductPhoto photo={photo} width={44} height={56} radius={radii.thumbnail} />
      )}
      <View style={styles.rowText}>
        <AppText variant="itemTitle">{title}</AppText>
        {detail !== '' && (
          <AppText variant="caption" color={colors.textMuted}>
            {detail}
          </AppText>
        )}
        <ClaimTags labels={tags} />
        {origin !== undefined && (
          <AppText variant="fine" color={colors.textMuted}>
            {origin}
          </AppText>
        )}
        {noList && <ToneChip label="No ingredient list yet" tone={verdictTones.incomplete} />}
      </View>
      {busy && <ActivityIndicator color={colors.textMuted} />}
    </Pressable>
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
  spinner: {
    marginTop: spacing.lg,
  },
  failure: {
    gap: spacing.md,
  },
  results: {
    gap: spacing.md,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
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
  rowText: {
    flex: 1,
    gap: 3,
  },
});
