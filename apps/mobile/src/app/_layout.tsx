import { useFonts } from 'expo-font';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';

import { api } from '../api/client';
import type { Preferences } from '../diets/preferences';
import { PreferencesProvider, usePreferences } from '../diets/PreferencesProvider';
import { loadPreferences } from '../diets/storage';
import { KnowledgeProvider } from '../knowledge/KnowledgeProvider';
import { knowledgeInUse, type Download } from '../knowledge/release';
import { loadDownload } from '../knowledge/storage';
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
  prefs: Preferences;
  recent: RecentScan[];
}

/**
 * What's saved on the phone: the newest ingredient database it downloaded, the diet choices read
 * against whichever database the engine will judge with, and the recent scans.
 */
async function loadSaved(): Promise<Saved> {
  const [download, recent] = await Promise.all([loadDownload(), loadRecentScans()]);
  const { kb } = knowledgeInUse(download, { preferBundledData: __DEV__ });
  return { download, prefs: await loadPreferences(kb), recent };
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
          <StatusBar style="dark" />
          <Screens />
        </ScansProvider>
      </PreferencesProvider>
    </KnowledgeProvider>
  );
}

/** Until the shopper has picked their diets, the first-run screen is the only one. */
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
        <Stack.Screen name="result/[barcode]/index" />
        <Stack.Screen name="result/[barcode]/[ingredient]" />
        <Stack.Screen name="search" />
        <Stack.Screen name="label" />
        <Stack.Screen name="ingredient/index" />
        <Stack.Screen name="ingredient/[id]" />
      </Stack.Protected>
      <Stack.Protected guard={!prefs.onboarded}>
        <Stack.Screen name="welcome" />
      </Stack.Protected>
    </Stack>
  );
}
