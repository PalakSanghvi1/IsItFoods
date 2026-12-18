import { useFonts } from 'expo-font';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';

import { api } from '../api/client';
import { PreferencesProvider, usePreferences } from '../diets/PreferencesProvider';
import { loadSavedPreferences } from '../diets/storage';
import { KnowledgeProvider } from '../knowledge/KnowledgeProvider';
import type { Download } from '../knowledge/release';
import { loadDownload } from '../knowledge/storage';
import type { AiAnswer } from '../privacy/ai-permission';
import { AiPermissionProvider } from '../privacy/AiPermissionProvider';
import { StartOverProvider } from '../privacy/StartOverProvider';
import { loadAiAnswer } from '../privacy/storage';
import type { RecentScan } from '../scan/recent';
import { ScansProvider } from '../scan/ScansProvider';
import { loadRecentScans } from '../scan/storage';
import { fontFiles } from '../theme/fonts';
import { colors } from '../theme/tokens';

// Keep the splash screen up until the fonts and what's saved on the phone are ready, so text
// never draws in the system font first and a returning shopper never sees the first-run screen.
void SplashScreen.preventAutoHideAsync();

interface Saved {
  download: Download | null;
  /** The diet choices as saved, which the provider reads against the database in use. */
  prefs: unknown;
  recent: RecentScan[];
  /** Whether Claude may read what the shopper sends, if they've answered. */
  aiAnswer: AiAnswer | null;
}

/**
 * What's saved on the phone: the newest ingredient database it downloaded, the diet choices, the
 * recent scans and the answer about Claude.
 */
async function loadSaved(): Promise<Saved> {
  const [download, prefs, recent, aiAnswer] = await Promise.all([
    loadDownload(),
    loadSavedPreferences(),
    loadRecentScans(),
    loadAiAnswer(),
  ]);
  return { download, prefs, recent, aiAnswer };
}

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts(fontFiles);
  const [saved, setSaved] = useState<Saved | null>(null);

  useEffect(() => {
    void loadSaved().then(setSaved);
    // Every install signs in anonymously in the background, ready for the first scan. Offline,
    // the first lookup signs in instead.
    api.signIn().catch(() => {});
  }, []);

  // If a font fails to load, carry on in the system font rather than staying on the splash screen.
  const ready = (fontsLoaded || fontError !== null) && saved !== null;

  useEffect(() => {
    if (ready) void SplashScreen.hideAsync();
  }, [ready]);

  if (!ready) return null;

  return (
    <KnowledgeProvider initial={saved.download}>
      <PreferencesProvider initial={saved.prefs}>
        <ScansProvider initial={saved.recent}>
          <AiPermissionProvider initial={saved.aiAnswer}>
            <StartOverProvider>
              <StatusBar style="dark" />
              <Screens />
            </StartOverProvider>
          </AiPermissionProvider>
        </ScansProvider>
      </PreferencesProvider>
    </KnowledgeProvider>
  );
}

/**
 * Until the shopper has picked their diets, the first-run screen is the only one. When "Delete my
 * data" starts the app over, the guard turns and Expo Router takes every other screen out of the
 * history, so there's nothing to go back to.
 */
function Screens() {
  const { prefs } = usePreferences();
  return (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: colors.background },
      }}
    >
      <Stack.Protected guard={prefs.onboarded}>
        <Stack.Screen name="index" />
        <Stack.Screen name="diets" />
        <Stack.Screen name="privacy" />
        <Stack.Screen name="result/[barcode]/index" />
        <Stack.Screen name="result/[barcode]/[ingredient]" />
        <Stack.Screen name="search" />
        <Stack.Screen name="label" />
        <Stack.Screen name="ingredient/index" />
        <Stack.Screen name="ingredient/[id]" />
        <Stack.Screen name="correction/[barcode]" />
      </Stack.Protected>
      <Stack.Protected guard={!prefs.onboarded}>
        <Stack.Screen name="welcome" />
      </Stack.Protected>
    </Stack>
  );
}
