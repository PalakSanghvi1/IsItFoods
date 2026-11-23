import { knowledgeBase } from '@isitfoods/engine';
import { useFonts } from 'expo-font';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';

import { api } from '../api/client';
import type { Preferences } from '../diets/preferences';
import { PreferencesProvider, usePreferences } from '../diets/PreferencesProvider';
import { loadPreferences } from '../diets/storage';
import type { RecentScan } from '../scan/recent';
import { ScansProvider } from '../scan/ScansProvider';
import { loadRecentScans } from '../scan/storage';
import { fontFiles } from '../theme/fonts';
import { colors } from '../theme/tokens';

// Keep the splash screen up until the fonts and what's saved on the phone are ready, so text
// never draws in the system font first and a returning shopper never sees the first-run screen.
void SplashScreen.preventAutoHideAsync();

interface Saved {
  prefs: Preferences;
  recent: RecentScan[];
}

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts(fontFiles);
  const [saved, setSaved] = useState<Saved | null>(null);

  useEffect(() => {
    void Promise.all([loadPreferences(knowledgeBase), loadRecentScans()]).then(([prefs, recent]) =>
      setSaved({ prefs, recent }),
    );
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
    <PreferencesProvider initial={saved.prefs}>
      <ScansProvider initial={saved.recent}>
        <StatusBar style="dark" />
        <Screens />
      </ScansProvider>
    </PreferencesProvider>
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
        <Stack.Screen name="correction/[barcode]" />
      </Stack.Protected>
      <Stack.Protected guard={!prefs.onboarded}>
        <Stack.Screen name="welcome" />
      </Stack.Protected>
    </Stack>
  );
}
