import { knowledgeBase } from '@isitfoods/engine';
import { useFonts } from 'expo-font';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';

import type { Preferences } from '../diets/preferences';
import { PreferencesProvider, usePreferences } from '../diets/PreferencesProvider';
import { loadPreferences } from '../diets/storage';
import { fontFiles } from '../theme/fonts';
import { colors } from '../theme/tokens';

// Keep the splash screen up until the fonts and the saved diet choices are ready, so text never
// draws in the system font first and a returning shopper never sees the first-run screen flash.
void SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts(fontFiles);
  const [prefs, setPrefs] = useState<Preferences | null>(null);

  useEffect(() => {
    void loadPreferences(knowledgeBase).then(setPrefs);
  }, []);

  // If a font fails to load, carry on in the system font rather than staying on the splash screen.
  const ready = (fontsLoaded || fontError !== null) && prefs !== null;

  useEffect(() => {
    if (ready) void SplashScreen.hideAsync();
  }, [ready]);

  if (!ready) return null;

  return (
    <PreferencesProvider initial={prefs}>
      <StatusBar style="dark" />
      <Screens />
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
      </Stack.Protected>
      <Stack.Protected guard={!prefs.onboarded}>
        <Stack.Screen name="welcome" />
      </Stack.Protected>
    </Stack>
  );
}
