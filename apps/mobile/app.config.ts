import type { ConfigContext, ExpoConfig } from 'expo/config';
import appName from '../../app-name.json';
import privacyPolicy from './privacy-policy.json';

/**
 * What the app reads to reach Supabase (`src/api/client.ts`). Expo Go gets them from
 * `apps/mobile/.env`. That file stays out of git, so EAS doesn't upload it, and a build on EAS
 * gets them from the project's EAS environment instead (`eas.json`'s profile names it).
 */
const SERVER_SETTINGS = ['EXPO_PUBLIC_SUPABASE_URL', 'EXPO_PUBLIC_SUPABASE_KEY'] as const;

/**
 * app.json, with the app's name from app-name.json at the root of the repo, the one place it's
 * written: under the icon, and wherever app.json says "{app}".
 *
 * A build on EAS's servers (EAS_BUILD) stops if a server setting is missing, rather than making an
 * app that can't reach the server, as the first TestFlight build did. It stops without the privacy
 * policy's address too: Apple wants the policy linked in the app, and testers get these builds.
 */
export default ({ config }: ConfigContext): ExpoConfig => {
  if (process.env.EAS_BUILD === 'true') {
    const missing = SERVER_SETTINGS.filter((name) => !process.env[name]);
    if (missing.length > 0) {
      const [verb, them] = missing.length > 1 ? ['aren’t', 'them'] : ['isn’t', 'it'];
      throw new Error(
        `${missing.join(' and ')} ${verb} set for this build. Add ${them} to the EAS environment ` +
          'the build profile names (eas.json), for example: npx eas-cli env:push production --path .env',
      );
    }
    if (!privacyPolicy.url.startsWith('https://')) {
      throw new Error(
        'The privacy policy has no address yet. Publish docs/privacy-policy.md, then put its ' +
          'https:// address in apps/mobile/privacy-policy.json.',
      );
    }
  }
  const named = JSON.stringify(config).replaceAll('{app}', () =>
    JSON.stringify(appName.name).slice(1, -1),
  );
  return { ...(JSON.parse(named) as ExpoConfig), name: appName.name };
};
