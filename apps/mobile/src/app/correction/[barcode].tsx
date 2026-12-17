import type { Product } from '@isitfoods/engine';
import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { useMemo, useRef, useState } from 'react';
import {
  ActionSheetIOS,
  Alert,
  Platform,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { api } from '../../api/client';
import { AppText } from '../../components/AppText';
import { Card, hitSlopFor, PrimaryButton, RadioCard } from '../../components/controls';
import { Icon } from '../../components/Icon';
import { AiNotice } from '../../components/privacy/AiNotice';
import { ScreenHeader } from '../../components/ScreenHeader';
import { VerdictChip } from '../../components/VerdictChip';
import {
  chooseEvidencePhoto,
  takeEvidencePhoto,
  type PickResult,
} from '../../correction/evidence-photo';
import {
  claimOptions,
  claimSubjects,
  correctionProblem,
  directionNote,
  ifRightLine,
  normalizeLink,
  scopeOptions,
  verdictsLine,
  type Scope,
} from '../../correction/form';
import {
  claudeReads,
  newRequestId,
  submitCorrection,
  submitErrorMessage,
  type EvidencePhoto,
} from '../../correction/submit';
import { usePreferences } from '../../diets/PreferencesProvider';
import { useKnowledge } from '../../knowledge/KnowledgeProvider';
import { photoFile } from '../../label/photo-file';
import type { AiPermission } from '../../privacy/ai-permission';
import { useAiPermission } from '../../privacy/AiPermissionProvider';
import { entryInProduct } from '../../result/explain';
import { displayName, judgeProduct, productName, ruleProduct } from '../../scan/product';
import { useScans } from '../../scan/ScansProvider';
import {
  colors,
  minTouchTarget,
  radii,
  spacing,
  textStyles,
  verdictTones,
  verifiedTone,
} from '../../theme/tokens';

const TITLE = 'Suggest a correction';
/** After a no. The form stays as it was. */
const NOT_SENT =
  'Your suggestion wasn’t sent. We can only take a photo, link or note if Claude may read it.';

/**
 * "Suggest a correction", from the mockup (build plan step 5.2): the ingredient it's about, where it
 * comes from, which products that's true for, and the evidence. Opened from a product's
 * result ("Something look wrong?"), or from one of its ingredients ("I know the answer").
 *
 * Claude reads the evidence for the reviewer, so a suggestion with any isn't sent until the shopper
 * has said Claude may (step 6.1). One without goes either way.
 */
export default function CorrectionScreen() {
  const { barcode, ingredient } = useLocalSearchParams<{ barcode: string; ingredient?: string }>();
  const { lookups, recent } = useScans();
  const lookup = lookups[barcode] ?? recent.find((s) => s.lookup.barcode === barcode)?.lookup;
  const { kb } = useKnowledge();
  const entry = ingredient ? kb.ingredients.find((i) => i.id === ingredient) : undefined;
  const backLabel = entry ? 'Back to ingredient' : 'Back to result';

  if (!lookup?.product || !lookup.ingredients) {
    return (
      <SafeAreaView style={styles.screen} edges={['top', 'left', 'right']}>
        <ScreenHeader title={TITLE} backLabel={backLabel} />
        <View style={styles.content}>
          <Card>
            <AppText variant="bodySmall" color={colors.textBody}>
              Open the product again to suggest a correction.
            </AppText>
          </Card>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'left', 'right']}>
      <ScreenHeader title={TITLE} backLabel={backLabel} />
      <CorrectionForm
        barcode={lookup.barcode}
        product={ruleProduct(lookup.barcode, lookup.product)}
        text={lookup.ingredients.text}
        fingerprint={lookup.ingredients.fingerprint}
        name={productName(lookup.product.name, lookup.product.brand)}
        brand={lookup.product.brand ? displayName(lookup.product.brand) : null}
        fixedEntry={entry?.id}
      />
    </SafeAreaView>
  );
}

function CorrectionForm({
  barcode,
  product,
  text,
  fingerprint,
  name,
  brand,
  fixedEntry,
}: {
  barcode: string;
  /** Where the product sits for verified rules. */
  product: Product;
  text: string;
  /** The list's fingerprint, so the suggestion is refused if the list has changed since. */
  fingerprint: string;
  name: string;
  brand: string | null;
  /** Opened from an ingredient: the suggestion is about it. */
  fixedEntry: string | undefined;
}) {
  const { prefs } = usePreferences();
  const { kb, rules } = useKnowledge();
  const { choice, permission, answer } = useAiPermission();
  // As the result screen judges it: the downloaded database, with the product's verified rules.
  const judgements = useMemo(
    () => judgeProduct(text, prefs, kb, { rules, product }),
    [text, prefs, kb, rules, product],
  );
  const subjects = useMemo(() => claimSubjects(judgements, kb), [judgements, kb]);

  const [subject, setSubject] = useState<string | null>(fixedEntry ?? null);
  const [claim, setClaim] = useState<string | null>(null);
  const [scope, setScope] = useState<Scope>('product');
  const [photo, setPhoto] = useState<EvidencePhoto | null>(null);
  const [link, setLink] = useState('');
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  // Asking whether Claude may read the evidence, before sending it.
  const [asking, setAsking] = useState(false);
  const scroll = useRef<ScrollViewInstance>(null);
  // The same suggestion sent again keeps its request id, so it's stored once; a changed one
  // gets a new id.
  const attempt = useRef<{ key: string; id: string } | null>(null);

  const entry =
    subject && subject !== 'product' ? kb.ingredients.find((i) => i.id === subject) : undefined;
  const options = useMemo(
    () => (entry ? claimOptions(entry.id, prefs, kb, rules) : []),
    [entry, prefs, kb, rules],
  );
  const option = options.find((o) => o.category === claim);
  const notes = option
    ? [ifRightLine(option.wouldBe), directionNote(option)].filter((n) => n !== null)
    : [];
  const now = entry ? entryInProduct(entry.id, judgements, kb) : [];
  const scopes = scopeOptions(brand);

  const edit =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      set(value);
      setError(null);
      setAsking(false);
    };

  function answerNotice(allowed: boolean) {
    const given = answer(allowed);
    setAsking(false);
    if (given) void send(given);
    else setError(NOT_SENT);
  }

  async function send(allowed: AiPermission | null) {
    const problem = correctionProblem(
      { subject, claim, hasPhoto: photo !== null, link, note },
      option,
    );
    if (problem) {
      setError(problem);
      return;
    }
    const content = {
      ingredient: entry?.id ?? null,
      comesFrom: entry && option ? option.category : null,
      scope,
      link: normalizeLink(link) ?? null,
      note: note.trim() || null,
      photo,
    };
    if (claudeReads(content) && !allowed) {
      setError(null);
      setAsking(true);
      return;
    }
    const key = JSON.stringify({ ...content, fingerprint, photo: photo?.uri ?? null });
    if (attempt.current?.key !== key) attempt.current = { key, id: newRequestId() };
    setSending(true);
    setError(null);
    try {
      await submitCorrection(
        api,
        { requestId: attempt.current.id, barcode, labelFingerprint: fingerprint, ...content },
        { photoPart: photoFile, permission: allowed },
      );
      setSent(true);
    } catch (e) {
      console.warn('Sending the suggestion failed:', e);
      setError(submitErrorMessage(e));
    } finally {
      setSending(false);
    }
  }

  function addPhoto() {
    const pick = async (how: () => Promise<PickResult>) => {
      try {
        const result = await how();
        if (result.kind === 'picked') {
          setPhoto(result.photo);
          setError(null);
          setAsking(false);
        } else if (result.kind === 'denied') {
          setError('Camera access is off. Turn it on in Settings, or choose a screenshot instead.');
        }
      } catch (e) {
        console.warn('Adding the photo failed:', e);
        setError('We couldn’t add that photo. Try another one.');
      }
    };
    const choices = ['Choose a screenshot or photo', 'Take a photo'];
    const chosen = (i: number) => {
      if (i === 0) void pick(chooseEvidencePhoto);
      if (i === 1) void pick(takeEvidencePhoto);
    };
    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions(
        { options: [...choices, 'Cancel'], cancelButtonIndex: choices.length },
        chosen,
      );
    } else {
      Alert.alert('Add evidence', undefined, [
        ...choices.map((label, i) => ({ text: label, onPress: () => chosen(i) })),
        { text: 'Cancel', style: 'cancel' as const },
      ]);
    }
  }

  if (sent) {
    const hasEvidence = photo !== null || Boolean(normalizeLink(link)) || note.trim() !== '';
    return (
      <ScrollView contentContainerStyle={styles.content}>
        <Card style={styles.sent}>
          <View style={styles.sentIcon}>
            <Icon name="check" size={26} color={verdictTones.yes.text} strokeWidth={2.5} />
          </View>
          <AppText variant="verdictTitle" accessibilityRole="header">
            Sent for review
          </AppText>
          <AppText variant="bodySmall" color={colors.textBody}>
            {hasEvidence
              ? 'Thanks. We’ll check your evidence before anything changes. Until then, nothing changes for other shoppers.'
              : 'Thanks. We’ll check it before anything changes. Until then, nothing changes for other shoppers.'}
          </AppText>
          {entry && (
            <Pressable
              onPress={() => router.push('/diets')}
              accessibilityRole="link"
              style={styles.link}
            >
              <AppText variant="buttonSmall" color={colors.accent}>
                Want it to count for you now? Add a personal override
              </AppText>
            </Pressable>
          )}
          <PrimaryButton
            label="Back to the result"
            onPress={() => router.dismissTo({ pathname: '/result/[barcode]', params: { barcode } })}
          />
        </Card>
      </ScrollView>
    );
  }

  return (
    <ScrollView
      ref={scroll}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      automaticallyAdjustKeyboardInsets
    >
      <Card style={styles.about}>
        <AppText variant="itemTitle">{entry ? entry.name : name}</AppText>
        {entry && (
          <AppText variant="caption" color={colors.textMuted}>
            in {name}
          </AppText>
        )}
        {now.length > 0 && (
          <View style={styles.chips}>
            <AppText variant="caption" color={colors.textMuted}>
              Now:
            </AppText>
            {now.map((d) => (
              <VerdictChip key={d.dietId} diet={d.name} verdict={d.verdict} />
            ))}
          </View>
        )}
      </Card>

      {fixedEntry === undefined && (
        <View style={styles.group} accessibilityRole="radiogroup">
          <AppText variant="heading" accessibilityRole="header">
            Which ingredient?
          </AppText>
          {subjects.map((s) => (
            <RadioCard
              key={s.entryId}
              title={s.name}
              subtitle={verdictsLine(s.verdicts)}
              selected={subject === s.entryId}
              onPress={() => {
                edit(setSubject)(s.entryId);
                setClaim(null);
              }}
            />
          ))}
          <RadioCard
            title="Something else about this product"
            subtitle="Tell us below"
            selected={subject === 'product'}
            onPress={() => {
              edit(setSubject)('product');
              setClaim(null);
            }}
          />
        </View>
      )}

      {entry && (
        <View style={styles.group} accessibilityRole="radiogroup">
          <AppText variant="heading" accessibilityRole="header">
            Where does this ingredient come from?
          </AppText>
          <AppText variant="caption" color={colors.textMuted}>
            Pick an answer only if your evidence says all of it. If you know just part, pick the
            last one.
          </AppText>
          {options.map((o) => (
            <RadioCard
              key={o.category}
              title={o.label}
              subtitle={o.detail ?? undefined}
              selected={claim === o.category}
              onPress={() => edit(setClaim)(o.category)}
            />
          ))}
          <RadioCard
            title="None of these, or I only know part of it"
            subtitle="Tell us below"
            selected={claim === 'other'}
            onPress={() => edit(setClaim)('other')}
          />
          {notes.length > 0 && (
            <View style={styles.directionNote}>
              {notes.map((text) => (
                <AppText key={text} variant="caption" color={verifiedTone.text}>
                  {text}
                </AppText>
              ))}
            </View>
          )}
        </View>
      )}

      {scopes.length > 1 && (
        <View style={styles.group} accessibilityRole="radiogroup">
          <AppText variant="heading" accessibilityRole="header">
            Which products is this true for?
          </AppText>
          {scopes.map((s) => (
            <RadioCard
              key={s.scope}
              title={s.label}
              selected={scope === s.scope}
              onPress={() => edit(setScope)(s.scope)}
            />
          ))}
          <AppText variant="caption" color={colors.textMuted}>
            We’ll narrow this if your evidence covers less.
          </AppText>
        </View>
      )}

      <View style={styles.group}>
        <AppText variant="heading" accessibilityRole="header">
          How do you know?
        </AppText>
        {photo ? (
          <View style={styles.attached}>
            <Image source={{ uri: photo.uri }} style={styles.thumbnail} contentFit="cover" />
            <AppText variant="listItem" style={styles.attachedText}>
              Screenshot or photo
            </AppText>
            <Pressable
              onPress={() => edit(setPhoto)(null)}
              accessibilityRole="button"
              accessibilityLabel="Remove the photo"
              hitSlop={hitSlopFor(36)}
              style={styles.remove}
            >
              <Icon name="close" size={16} color={colors.textMuted} />
            </Pressable>
          </View>
        ) : (
          <Pressable
            onPress={addPhoto}
            accessibilityRole="button"
            style={({ pressed }) => [styles.addPhoto, pressed && styles.addPhotoPressed]}
          >
            <AppText variant="button" color={colors.accent}>
              Add a screenshot or photo
            </AppText>
          </Pressable>
        )}
        <View style={styles.field}>
          <AppText variant="fieldLabel">Link (optional)</AppText>
          <TextInput
            value={link}
            onChangeText={edit(setLink)}
            accessibilityLabel="Link (optional)"
            placeholder="https://"
            placeholderTextColor={colors.textMuted}
            keyboardType="url"
            autoCapitalize="none"
            autoCorrect={false}
            textContentType="URL"
            style={styles.input}
          />
        </View>
        <View style={styles.field}>
          <AppText variant="fieldLabel">Tell us what you found</AppText>
          <TextInput
            value={note}
            onChangeText={edit(setNote)}
            accessibilityLabel="Tell us what you found"
            placeholder="e.g. Customer service replied on Oct 20 that the cheese uses microbial enzymes."
            placeholderTextColor={colors.textMuted}
            multiline
            maxLength={2000}
            style={[styles.input, styles.noteInput]}
          />
        </View>
        <AppText variant="caption" color={colors.textMuted}>
          We read what you send, and so does Claude, an AI service made by Anthropic. Crop or cover
          anything private first, like your name or email address.
        </AppText>
      </View>

      <AppText variant="caption" color={colors.textMuted}>
        We review every suggestion. Nothing changes for other shoppers until it’s verified.
      </AppText>

      {asking && (
        // It opens at the foot of the form, so bring its start into view.
        <View
          onLayout={(e) =>
            scroll.current?.scrollTo({
              y: e.nativeEvent.layout.y - spacing.section,
              animated: true,
            })
          }
        >
          <AiNotice
            choice={choice}
            allowLabel="Yes, send for review"
            declineLabel="No, don’t send it"
            onAnswer={answerNotice}
          />
        </View>
      )}

      <View style={styles.sendGroup}>
        {!asking && (
          <PrimaryButton
            label={sending ? 'Sending…' : 'Send for review'}
            onPress={() => void send(permission)}
            disabled={sending}
          />
        )}
        {error !== null && (
          <AppText variant="captionStrong" color={verdictTones.no.text} accessibilityRole="alert">
            {error}
          </AppText>
        )}
      </View>
    </ScrollView>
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
  about: {
    gap: 2,
    paddingVertical: spacing.lg,
    paddingHorizontal: spacing.card,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.sm,
    paddingTop: spacing.sm,
  },
  group: {
    gap: spacing.md,
  },
  directionNote: {
    paddingVertical: 10,
    paddingHorizontal: spacing.lg,
    backgroundColor: verifiedTone.background,
    borderRadius: radii.button,
  },
  attached: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: spacing.md,
    paddingLeft: spacing.md,
    paddingRight: spacing.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.button,
  },
  thumbnail: {
    width: 40,
    height: 40,
    borderRadius: radii.thumbnail,
    backgroundColor: colors.sunken,
  },
  attachedText: {
    flex: 1,
  },
  remove: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 18,
  },
  addPhoto: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.borderDashed,
    borderRadius: radii.button,
  },
  addPhotoPressed: {
    backgroundColor: colors.background,
  },
  field: {
    gap: spacing.sm,
  },
  input: {
    ...textStyles.input,
    minHeight: 46,
    paddingVertical: spacing.lg,
    paddingHorizontal: spacing.lg,
    color: colors.text,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.button,
  },
  noteInput: {
    minHeight: 96,
    textAlignVertical: 'top',
  },
  sendGroup: {
    gap: spacing.sm,
  },
  sent: {
    gap: spacing.lg,
    padding: 20,
  },
  sentIcon: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: verdictTones.yes.background,
    borderRadius: 24,
  },
  link: {
    minHeight: minTouchTarget,
    justifyContent: 'center',
  },
});
