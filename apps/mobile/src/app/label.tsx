import { normalizeBarcode } from '@isitfoods/engine';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  useWindowDimensions,
  type HostInstance,
  type ScrollViewInstance,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { api } from '../api/client';
import { AppText } from '../components/AppText';
import { Card, PrimaryButton, SecondaryButton } from '../components/controls';
import { PhotoSizeBar, ZoomablePhoto } from '../components/label/PhotoPane';
import { useKeyboardOverlap } from '../components/label/useKeyboardOverlap';
import { AiNotice } from '../components/privacy/AiNotice';
import { Verdicts } from '../components/result/Verdicts';
import { ScreenHeader } from '../components/ScreenHeader';
import {
  canRetry,
  isUnclear,
  LIST_ACTION_LABELS,
  listActions,
  photoStatus,
  savePart,
  type ListAction,
  type PhotoStatus,
  type ReadState,
  type SavePart,
  type SaveState,
} from '../label/compare';
import { photoFile } from '../label/photo-file';
import {
  paneLayout,
  PHOTO_MARGIN,
  stepSize,
  textBoxHeights,
  type PhotoPlace,
  type PhotoSize,
} from '../label/photo-pane';
import { keptPhoto } from '../label/photo-store';
import {
  confirmErrorMessage,
  confirmLabelRead,
  readLabel,
  readLabelErrorMessage,
  canRetryRead,
} from '../label/read-label';
import { SAMPLE_LIST } from '../label/sample';
import { useAiPermission } from '../privacy/AiPermissionProvider';
import { labelScreenNote } from '../result/check-package';
import { displayName, productName, ruleProduct } from '../scan/product';
import { useScans } from '../scan/ScansProvider';
import { colors, radii, spacing, textStyles, verdictTones } from '../theme/tokens';

/**
 * A photographed or typed ingredient list, and its verdicts (build plan step 4.6). A photo is read
 * by the label-reading function, and the list shows here, where the shopper can fix it, and the
 * rules engine judges it on the phone: their own photo decides their own verdict.
 *
 * The photo stays at the top, as large as the screen allows, and the shopper can zoom into it while
 * the list read from it scrolls underneath, so they can compare the two line by line.
 *
 * A trusted read of a product's label can also be saved for other shoppers, but only once the
 * shopper says "This matches the package". It then becomes the product's list for everyone if it's
 * the list already shown; a changed or first list waits for the owner's review, so a wrong photo
 * can't mislead everyone.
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
  // Whether the text box takes the keyboard as it opens: yes when the shopper asked to type, not
  // when an unclear read opens it for them to compare with the package first.
  const [focusEditor, setFocusEditor] = useState(state.kind === 'typing');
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

  // The space under the title, measured once the screen is laid out, and the photo's size in it.
  const [body, setBody] = useState<{ width: number; height: number } | null>(null);
  const [chosenSize, setChosenSize] = useState<PhotoSize | null>(null);
  // Where the shopper zoomed in on the photo, kept while the photo changes size.
  const photoPlace = useRef<PhotoPlace | null>(null);
  const keyboard = useKeyboardOverlap();
  // The shopper's text size (iOS's Larger Text), which the text box's label and button grow with.
  const { fontScale } = useWindowDimensions();
  const list = useRef<ScrollViewInstance>(null);
  const listContent = useRef<HostInstance>(null);
  const editor = useRef<HostInstance>(null);
  const typing = useRef(false);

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
        if (isUnclear(read)) {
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

  function openEditor() {
    setFocusEditor(true);
    setEditing(true);
  }

  function answerNotice(allowed: boolean) {
    // A yes starts the read, through the effect above.
    if (answer(allowed) !== null) return;
    setState({ kind: 'declined' });
    openEditor();
  }

  function retryRead() {
    if (!canRetry(state, editing, checked)) return;
    setState({ kind: 'reading' });
    setAttempt((a) => a + 1);
  }

  function act(action: ListAction) {
    if (action === 'retry') retryRead();
    else if (action === 'another') router.back();
    else openEditor();
  }

  const product = barcode ? lookups[barcode]?.product : undefined;
  // A list for a barcode counts that product's verified rules, matched against the list's own
  // text, so a rule checked against a different list doesn't count.
  const normalized = barcode ? normalizeBarcode(barcode) : null;
  const scope = normalized ? ruleProduct(normalized, product) : undefined;
  const name = product ? productName(product.name, product.brand) : 'this product';
  const brand = product?.brand ? displayName(product.brand) : 'the maker';

  const read = state.kind === 'read' ? state.read : null;
  const status = photo ? photoStatus(state, asking) : null;
  const saving = savePart({ read, barcode, checked, editing, save });
  const actions = listActions({ state, editing, checked, save });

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
    typing.current = false;
    if (save.kind === 'failed') setSave({ kind: 'idle' });
  }

  // The photo takes a share of the space under the title, less while the keyboard is up, and the
  // list gets the rest.
  const width = (body?.width ?? 0) - 2 * spacing.gutter;
  const size = chosenSize ?? (asking ? 'small' : 'medium');
  const space = {
    available: (body?.height ?? 0) - keyboard,
    width,
    keyboard: keyboard > 0,
    fontScale,
  };
  const layout = paneLayout(space, photo ?? null, size);
  const box = textBoxHeights(layout.list, fontScale);
  const smaller = photo ? stepSize(space, photo, size, -1) : null;
  const bigger = photo ? stepSize(space, photo, size, 1) : null;

  // While the shopper types, keep the text box in view as the keyboard and the photo change size.
  useEffect(() => {
    if (typing.current) bringIntoView(list, listContent, editor);
  }, [keyboard, layout.photo]);

  const listPart = editing ? (
    <View ref={editor} style={styles.editor}>
      <AppText variant="fieldLabel">Ingredient list</AppText>
      <TextInput
        value={draft}
        onChangeText={setDraft}
        accessibilityLabel="Ingredient list"
        placeholder="Paste or type the ingredients, as printed on the package"
        placeholderTextColor={colors.textMuted}
        multiline
        autoFocus={focusEditor}
        autoCorrect={false}
        onFocus={() => {
          typing.current = true;
          bringIntoView(list, listContent, editor);
        }}
        onBlur={() => {
          typing.current = false;
        }}
        // A long list scrolls inside the box, which keeps the cursor above the keyboard.
        style={[styles.input, { minHeight: box.min, maxHeight: box.max }]}
      />
      <PrimaryButton label="Check it" onPress={check} disabled={draft.trim() === ''} />
      {state.kind === 'typing' && draft === '' && (
        <SecondaryButton label="Try a sample" onPress={() => setDraft(SAMPLE_LIST)} />
      )}
    </View>
  ) : photo && checked !== null ? (
    <View style={styles.listPart}>
      <AppText variant="fieldLabel">Ingredient list</AppText>
      <View style={styles.listText}>
        <AppText variant="label" color={colors.textBody} selectable>
          {checked}
        </AppText>
      </View>
    </View>
  ) : null;

  const buttons = actions.length > 0 && (
    <View style={styles.buttons}>
      {actions.map((action) => (
        <SecondaryButton
          key={action}
          label={LIST_ACTION_LABELS[action]}
          onPress={() => act(action)}
        />
      ))}
    </View>
  );

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'left', 'right']}>
      <ScreenHeader title={photo ? 'Label photo' : 'Type the list'} />
      <View
        // Its foot makes room for the keyboard, so the list ends above it.
        style={[styles.body, { paddingBottom: keyboard }]}
        onLayout={(event) => {
          const { width: w, height: h } = event.nativeEvent.layout;
          setBody({ width: w, height: h });
        }}
      >
        {/* On the smallest screens with the keyboard up, the photo gives way to the text box. */}
        {body !== null && photo && layout.photo > 0 && (
          <View style={styles.photoArea}>
            <ZoomablePhoto
              key={`${width}x${layout.photo}`}
              photo={photo}
              width={width}
              height={layout.photo}
              placeRef={photoPlace}
            />
            {layout.bar && (
              <PhotoSizeBar
                onSmaller={smaller === null ? null : () => setChosenSize(smaller)}
                onBigger={bigger === null ? null : () => setChosenSize(bigger)}
              />
            )}
          </View>
        )}

        {body !== null && (
          <ScrollView
            ref={list}
            innerViewRef={listContent}
            style={styles.list}
            contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
          >
            {status && (
              <Card style={styles.card}>
                <StatusLines status={status} />
                {listPart}
                {saving && <SaveSection part={saving} onConfirm={() => void confirm()} />}
                {buttons}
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

            {!photo && listPart}
            {!photo && buttons}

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
        )}
      </View>
    </SafeAreaView>
  );
}

/**
 * Scrolls the list so the text box's label sits at its top, with the box and "Check it" under it,
 * above the keyboard.
 */
function bringIntoView(
  list: RefObject<ScrollViewInstance | null>,
  content: RefObject<HostInstance | null>,
  target: RefObject<HostInstance | null>,
) {
  const into = content.current;
  if (!target.current || !into) return;
  target.current.measureLayout(into, (_x, y) => {
    list.current?.scrollTo({ y: Math.max(0, y - spacing.lg), animated: true });
  });
}

/** What happened to the photo, under it. */
function StatusLines({ status }: { status: PhotoStatus }) {
  const lineColor =
    status.tone === 'plain'
      ? colors.textMuted
      : status.tone === 'warn'
        ? colors.textBody
        : verdictTones.no.text;
  return (
    <View style={styles.status}>
      {status.title !== null && (
        <View style={styles.statusTitle}>
          {status.busy && <ActivityIndicator color={colors.textMuted} />}
          <AppText
            variant="cardTitle"
            color={status.tone === 'warn' ? verdictTones.cant_confirm.text : colors.text}
          >
            {status.title}
          </AppText>
        </View>
      )}
      {status.lines.map((line, i) => (
        <AppText
          key={i}
          variant="bodySmall"
          color={lineColor}
          {...(status.tone === 'error' && { accessibilityRole: 'alert' as const })}
        >
          {line}
        </AppText>
      ))}
    </View>
  );
}

/** Whether the list matches the package, to save it for other shoppers, under the list. */
function SaveSection({ part, onConfirm }: { part: SavePart; onConfirm: () => void }) {
  if (part.kind === 'saved') {
    return (
      <View style={styles.save}>
        <AppText variant="heading">{part.title}</AppText>
        <AppText variant="bodySmall" color={colors.textBody}>
          {part.text}
        </AppText>
      </View>
    );
  }
  return (
    <View style={styles.save}>
      {part.kind === 'ask' && (
        <AppText variant="heading" accessibilityRole="header">
          {part.question}
        </AppText>
      )}
      <AppText variant="bodySmall" color={colors.textBody}>
        {part.text}
      </AppText>
      {part.kind === 'ask' && part.button !== null && (
        <PrimaryButton label={part.button} onPress={onConfirm} disabled={part.saving} />
      )}
      {part.error !== null && (
        <AppText variant="captionStrong" color={verdictTones.no.text} accessibilityRole="alert">
          {part.error}
        </AppText>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.background,
  },
  body: {
    flex: 1,
  },
  photoArea: {
    paddingTop: PHOTO_MARGIN,
    paddingHorizontal: spacing.gutter,
  },
  list: {
    flex: 1,
  },
  content: {
    gap: spacing.section,
    paddingTop: spacing.md,
    paddingHorizontal: spacing.gutter,
    paddingBottom: 28,
  },
  card: {
    gap: spacing.lg,
  },
  status: {
    gap: spacing.xs,
  },
  statusTitle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  listPart: {
    gap: spacing.sm,
  },
  listText: {
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
    backgroundColor: colors.background,
    borderRadius: radii.control,
  },
  save: {
    gap: spacing.md,
  },
  buttons: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.md,
  },
  editor: {
    gap: spacing.md,
  },
  input: {
    ...textStyles.input,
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
