import { normalizeBarcode } from '@isitfoods/engine';
import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { api } from '../api/client';
import { AppText } from '../components/AppText';
import { Card, PrimaryButton, SecondaryButton } from '../components/controls';
import { AiNotice } from '../components/privacy/AiNotice';
import { Verdicts } from '../components/result/Verdicts';
import { ScreenHeader } from '../components/ScreenHeader';
import { photoFile } from '../label/photo-file';
import { keptPhoto } from '../label/photo-store';
import {
  confirmErrorMessage,
  confirmLabelRead,
  readLabel,
  readLabelErrorMessage,
  canRetryRead,
  type LabelRead,
} from '../label/read-label';
import { SAMPLE_LIST } from '../label/sample';
import { useAiPermission } from '../privacy/AiPermissionProvider';
import { labelScreenNote } from '../result/check-package';
import { displayName, productName, ruleProduct } from '../scan/product';
import { useScans } from '../scan/ScansProvider';
import { colors, radii, spacing, textStyles, verdictTones } from '../theme/tokens';

type ReadState =
  // Waits for the shopper's permission, and sends nothing until there is one (`asking`).
  | { kind: 'reading' }
  | { kind: 'read'; read: LabelRead }
  | { kind: 'no_list' }
  // `retry`: whether sending the same photo again might work.
  | { kind: 'failed'; message: string; retry: boolean }
  // The shopper said Claude can't read the photo, so it wasn't sent.
  | { kind: 'declined' }
  | { kind: 'typing' };

/** Saving a read for its product, once the shopper says it matches the package. */
type SaveState =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'pending' }
  // Published for everyone; `shown` is false when a newer list still comes first.
  | { kind: 'published'; shown: boolean }
  | { kind: 'failed'; message: string };

/**
 * A photographed or typed ingredient list, and its verdicts (build plan step 4.6). A photo is read
 * by the label-reading function, and the list shows here, where the shopper can fix it, and the
 * rules engine judges it on the phone: their own photo decides their own verdict.
 *
 * A trusted read of a product's label can also be saved for other shoppers, but only once the
 * shopper says "This matches the package". It then becomes the product's list for everyone if it's
 * the list already shown; a changed or first list waits for another shopper's photo of the same
 * list, or the owner's review, so one wrong photo can't mislead everyone.
 *
 * When part of the label couldn't be read, Claude leaves it out rather than guess, so the list
 * may be incomplete: then no verdict shows until the shopper has compared the list with the
 * package and checked it, since a missing ingredient could turn a No into a wrong Yes.
 *
 * Claude reads the photo, so it isn't sent until the shopper has said Claude may (step 6.1). After a
 * no they type the list instead, which never leaves the phone.
 */
export default function LabelScreen() {
  const params = useLocalSearchParams<{
    photo?: string;
    barcode?: string;
    mode?: string;
    // A list to start typing from, as the ingredient lookup's "Check it as a list" sends it.
    text?: string;
  }>();
  const { lookUp, lookups } = useScans();
  const { choice, permission, answer } = useAiPermission();
  const photo = keptPhoto(params.photo);
  const barcode = params.barcode;
  const [state, setState] = useState<ReadState>(
    photo && params.mode !== 'type' ? { kind: 'reading' } : { kind: 'typing' },
  );
  // The list being edited, and the list that was last checked.
  const [draft, setDraft] = useState(params.mode === 'type' ? (params.text ?? '') : '');
  const [checked, setChecked] = useState<string | null>(null);
  const [editing, setEditing] = useState(state.kind === 'typing');
  const [save, setSave] = useState<SaveState>({ kind: 'idle' });
  // Each "Try again" sends the same photo once more; `started` is the last attempt sent.
  const [attempt, setAttempt] = useState(0);
  const started = useRef(-1);
  // False once the shopper has left, so a read that finishes later changes nothing: the router
  // would otherwise replace whichever screen is in front.
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );

  useEffect(() => {
    if (!photo || state.kind !== 'reading' || !permission || started.current >= attempt) return;
    started.current = attempt;
    readLabel(api, photo, barcode, { photoPart: photoFile, permission })
      .then((read) => {
        if (!alive.current) return;
        if (read.outcome === 'no_list' || !read.text) {
          setState({ kind: 'no_list' });
          return;
        }
        setState({ kind: 'read', read });
        setDraft(read.text);
        if (read.outcome === 'unclear' || read.unreadable.length > 0) {
          // Possibly incomplete: the shopper checks it against the package first.
          setEditing(true);
        } else {
          setChecked(read.text);
        }
      })
      .catch((error: unknown) => {
        // The message to the shopper is general; the dev server's log shows what went wrong.
        console.warn('Reading the label failed', error);
        if (alive.current) {
          setState({
            kind: 'failed',
            message: readLabelErrorMessage(error),
            retry: canRetryRead(error),
          });
        }
      });
  }, [photo, state.kind, permission, barcode, attempt]);

  const asking = state.kind === 'reading' && permission === null;

  function answerNotice(allowed: boolean) {
    // A yes starts the read, through the effect above.
    if (answer(allowed) !== null) return;
    setState({ kind: 'declined' });
    setEditing(true);
  }

  // Not while the shopper is typing, nor once they've checked a list of their own, which a read
  // would replace.
  const canRetry = state.kind === 'failed' && state.retry && !editing && checked === null;

  function retryRead() {
    if (!canRetry) return;
    setState({ kind: 'reading' });
    setAttempt((a) => a + 1);
  }

  const product = barcode ? lookups[barcode]?.product : undefined;
  // A list for a barcode counts that product's verified rules, matched against the list's own
  // text, so a rule checked against a different list doesn't count.
  const normalized = barcode ? normalizeBarcode(barcode) : null;
  const scope = normalized ? ruleProduct(normalized, product) : undefined;
  const name = product ? productName(product.name, product.brand) : 'this product';
  const brand = product?.brand ? displayName(product.brand) : 'the maker';

  const read = state.kind === 'read' ? state.read : null;
  // Only a list as read can be saved, and not while it's being edited: a fixed one is the
  // shopper's own.
  const savable =
    read !== null &&
    read.readId !== null &&
    barcode !== undefined &&
    !editing &&
    checked?.trim() === read.text?.trim();

  async function confirm() {
    if (!read?.readId || !barcode || save.kind === 'saving') return;
    setSave({ kind: 'saving' });
    try {
      const confirmation = await confirmLabelRead(api, read.readId);
      if (!alive.current) return;
      if (confirmation.status === 'pending') {
        setSave({ kind: 'pending' });
        return;
      }
      if (!confirmation.current) {
        setSave({ kind: 'published', shown: false });
        return;
      }
      // Published and shown: open the product's result with its new list.
      setSave({ kind: 'published', shown: true });
      const lookup = await lookUp(barcode).catch(() => null);
      if (!alive.current) return;
      if (lookup) router.replace(`/result/${lookup.barcode}`);
    } catch (error) {
      console.warn('Saving the label read failed', error);
      if (alive.current) setSave({ kind: 'failed', message: confirmErrorMessage(error) });
    }
  }

  function check() {
    const text = draft.trim();
    if (text === '') return;
    setChecked(text);
    setEditing(false);
    if (save.kind === 'failed') setSave({ kind: 'idle' });
  }

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'left', 'right']}>
      <ScreenHeader title={photo ? 'Label photo' : 'Type the list'} />
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
      >
        {photo && (
          <Card style={styles.photoCard}>
            <Image
              source={photo.uri}
              style={styles.photo}
              contentFit="cover"
              accessibilityLabel="Your photo of the label"
            />
            <View style={styles.photoText}>
              <PhotoStatus state={state} asking={asking} />
            </View>
          </Card>
        )}

        {asking && (
          <AiNotice
            choice={choice}
            allowLabel="Yes, read the photo"
            declineLabel="No, I’ll type the list"
            onAnswer={answerNotice}
          />
        )}

        {(state.kind === 'read' || state.kind === 'no_list' || state.kind === 'failed') && (
          <View style={styles.buttons}>
            {canRetry && <SecondaryButton label="Try again" onPress={retryRead} />}
            <SecondaryButton label="Take another photo" onPress={() => router.back()} />
            {/* Not while saving: publishing opens the result, which would drop an edit. */}
            {!editing && save.kind !== 'saving' && (
              <SecondaryButton
                label={state.kind === 'read' ? 'Fix the text' : 'Type the list'}
                onPress={() => setEditing(true)}
              />
            )}
          </View>
        )}
        {(state.kind === 'typing' || state.kind === 'declined') && !editing && (
          <SecondaryButton label="Edit the list" onPress={() => setEditing(true)} />
        )}

        {editing && (
          <View style={styles.editor}>
            <AppText variant="fieldLabel">Ingredient list</AppText>
            <TextInput
              value={draft}
              onChangeText={setDraft}
              accessibilityLabel="Ingredient list"
              placeholder="Paste or type the ingredients, as printed on the package"
              placeholderTextColor={colors.textMuted}
              multiline
              autoFocus={state.kind === 'typing'}
              autoCorrect={false}
              style={styles.input}
            />
            <PrimaryButton label="Check it" onPress={check} disabled={draft.trim() === ''} />
            {state.kind === 'typing' && draft === '' && (
              <SecondaryButton label="Try a sample" onPress={() => setDraft(SAMPLE_LIST)} />
            )}
          </View>
        )}

        {read !== null && read.readId !== null && barcode !== undefined && checked !== null && (
          <Card style={styles.saveCard}>
            {save.kind === 'published' ? (
              <>
                <AppText variant="cardTitle">Thanks, it’s saved for everyone</AppText>
                <AppText variant="bodySmall" color={colors.textBody}>
                  {save.shown
                    ? 'This is now the list other shoppers see for this product.'
                    : 'A newer list for this product still comes first, so shoppers see that one for now.'}
                </AppText>
              </>
            ) : save.kind === 'pending' ? (
              <>
                <AppText variant="cardTitle">Thanks, it’s saved</AppText>
                <AppText variant="bodySmall" color={colors.textBody}>
                  Other shoppers will see this list once another photo of the package matches it, or
                  once it’s reviewed. Your verdict below uses your photo.
                </AppText>
              </>
            ) : (
              <>
                <AppText variant="cardTitle">Does this match the package?</AppText>
                <AppText variant="bodySmall" color={colors.textBody}>
                  {savable
                    ? 'Compare the list below with the package, word for word. If it matches, save it so the next shopper gets an answer too.'
                    : editing
                      ? 'Finish checking the list first.'
                      : 'You fixed the list, so it’s used for you only. Only a list as it was read can be saved.'}
                </AppText>
                {savable && (
                  <PrimaryButton
                    label={save.kind === 'saving' ? 'Saving…' : 'This matches the package'}
                    onPress={() => void confirm()}
                    disabled={save.kind === 'saving'}
                  />
                )}
                {save.kind === 'failed' && (
                  <AppText
                    variant="captionStrong"
                    color={verdictTones.no.text}
                    accessibilityRole="alert"
                  >
                    {save.message}
                  </AppText>
                )}
              </>
            )}
          </Card>
        )}

        {checked !== null && (
          <Verdicts
            text={checked}
            productName={name}
            brand={brand}
            {...(scope !== undefined && { product: scope })}
          />
        )}

        {checked !== null && (
          <AppText variant="fine" color={colors.textMuted}>
            {labelScreenNote(state.kind === 'read' ? 'photo' : 'typed')}
          </AppText>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

/** What happened to the photo, next to it. */
function PhotoStatus({ state, asking }: { state: ReadState; asking: boolean }) {
  if (asking) {
    return (
      <>
        <AppText variant="cardTitle">Not sent yet</AppText>
        <AppText variant="bodySmall" color={colors.textMuted}>
          Your photo is only on this phone.
        </AppText>
      </>
    );
  }
  if (state.kind === 'declined') {
    return (
      <>
        <AppText variant="cardTitle">Your photo wasn’t sent</AppText>
        <AppText variant="bodySmall" color={colors.textMuted}>
          Type the list from the package instead. The app checks it on this phone.
        </AppText>
      </>
    );
  }
  if (state.kind === 'reading') {
    return (
      <>
        <View style={styles.reading}>
          <ActivityIndicator color={colors.textMuted} />
          <AppText variant="cardTitle">Reading the label</AppText>
        </View>
        <AppText variant="bodySmall" color={colors.textMuted}>
          This takes a few seconds.
        </AppText>
      </>
    );
  }
  if (
    state.kind === 'read' &&
    (state.read.outcome === 'unclear' || state.read.unreadable.length > 0)
  ) {
    return (
      <>
        <AppText variant="cardTitle" color={verdictTones.cant_confirm.text}>
          Parts of the label were hard to read
        </AppText>
        {state.read.unreadable.map((part) => (
          <AppText key={part} variant="bodySmall" color={colors.textBody}>
            {part}
          </AppText>
        ))}
        <AppText variant="bodySmall" color={colors.textBody}>
          Compare the list below with the package, fill in anything missing, then check it. Or take
          a clearer photo.
        </AppText>
      </>
    );
  }
  if (state.kind === 'read') {
    return (
      <>
        <AppText variant="cardTitle">Read from your photo</AppText>
        <AppText variant="bodySmall" color={colors.textMuted}>
          Check that the list below matches the package.
        </AppText>
      </>
    );
  }
  if (state.kind === 'no_list') {
    return (
      <>
        <AppText variant="cardTitle">No ingredient list in this photo</AppText>
        <AppText variant="bodySmall" color={colors.textMuted}>
          Fit the whole list in the frame and try again.
        </AppText>
      </>
    );
  }
  if (state.kind === 'failed') {
    return (
      <AppText variant="bodySmall" color={verdictTones.no.text} accessibilityRole="alert">
        {state.message}
      </AppText>
    );
  }
  return null;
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
  photoCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.lg,
    padding: spacing.lg,
  },
  photo: {
    width: 64,
    height: 80,
    borderRadius: radii.control,
    backgroundColor: colors.sunken,
  },
  photoText: {
    flex: 1,
    gap: spacing.xs,
  },
  reading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  buttons: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.md,
  },
  saveCard: {
    gap: spacing.md,
  },
  editor: {
    gap: spacing.md,
  },
  input: {
    ...textStyles.input,
    minHeight: 140,
    paddingTop: spacing.lg,
    paddingBottom: spacing.lg,
    paddingHorizontal: spacing.card,
    color: colors.text,
    textAlignVertical: 'top',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.button,
  },
});
