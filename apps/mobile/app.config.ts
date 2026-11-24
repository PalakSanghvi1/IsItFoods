import type { ConfigContext, ExpoConfig } from 'expo/config';
import appName from '../../app-name.json';

/**
 * app.json, with the app's name from app-name.json at the root of the repo, the one place it's
 * written: under the icon, and wherever app.json says "{app}".
 */
export default ({ config }: ConfigContext): ExpoConfig => {
  const named = JSON.stringify(config).replaceAll('{app}', () =>
    JSON.stringify(appName.name).slice(1, -1),
  );
  return { ...(JSON.parse(named) as ExpoConfig), name: appName.name };
};
