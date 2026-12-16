import AsyncStorage from '@react-native-async-storage/async-storage';
import { useState } from 'react';
import { StyleSheet } from 'react-native';

import { timeRelease, TIMING_RULES, type ReleaseTiming } from '../../knowledge/release-timing';
import { lastLoadTiming } from '../../knowledge/storage';
import { colors, spacing } from '../../theme/tokens';
import { AppText } from '../AppText';
import { Card, SecondaryButton } from '../controls';

const ms = (value: number) => `${Math.round(value)} ms`;

/** One run, in a line the owner can copy into a message. */
function describe(run: ReleaseTiming, n: number): string {
  return (
    `${n}. At launch ${ms(run.launch.totalMs)} (read ${ms(run.launch.readMs)}, parse ` +
    `${ms(run.launch.parseMs)}, check ${ms(run.launch.checkMs)}). Download: parse ` +
    `${ms(run.download.parseMs)}, check ${ms(run.download.checkMs)}; save ${ms(run.saveMs)}. ` +
    `${(run.answerBytes / 1_000_000).toFixed(2)} MB.`
  );
}

/**
 * Development builds only (build plan step 5.6c): how long this launch took to read the saved
 * release, and a button that times this phone reading a release with 5,000 product rules, as the app
 * reads a downloaded one and its saved copy at launch. It saves under its own key, never the real
 * download's, and removes it after.
 */
export function ReleaseTimingCard() {
  const [running, setRunning] = useState(false);
  const [runs, setRuns] = useState<ReleaseTiming[]>([]);
  const [failed, setFailed] = useState<string | null>(null);
  const launch = lastLoadTiming();

  function run() {
    setRunning(true);
    setFailed(null);
    // The timing holds the JavaScript thread, so let "Timing…" show first.
    setTimeout(() => {
      timeRelease(AsyncStorage, () => performance.now())
        .then((timing) => setRuns((done) => [...done, timing]))
        .catch((error: unknown) =>
          setFailed(error instanceof Error ? error.message : String(error)),
        )
        .finally(() => setRunning(false));
    }, 100);
  }

  return (
    <Card style={styles.card}>
      <AppText variant="heading">Release timing (development only)</AppText>
      <AppText variant="caption" color={colors.textMuted}>
        Reads a made-up release with {TIMING_RULES.toLocaleString('en-US')} product rules as this
        phone reads a real one. Tap it three times.
      </AppText>
      {launch !== null && (
        <AppText variant="caption" selectable>
          This launch read the saved release ({launch.rules.toLocaleString('en-US')} rules) in{' '}
          {ms(launch.ms)}.
        </AppText>
      )}
      <SecondaryButton
        label={running ? 'Timing…' : `Time a ${TIMING_RULES.toLocaleString('en-US')}-rule release`}
        onPress={run}
        disabled={running}
      />
      {runs.map((timing, i) => (
        <AppText key={i} variant="caption" selectable>
          {describe(timing, i + 1)}
        </AppText>
      ))}
      {failed !== null && (
        <AppText variant="caption" color={colors.textMuted}>
          It failed: {failed}
        </AppText>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: spacing.md,
  },
});
