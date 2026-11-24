import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import appName from '../../../app-name.json';
import appConfig from '../app.config';

describe('the app’s name', () => {
  const file = readFileSync(new URL('../app.json', import.meta.url), 'utf8');
  const { expo } = JSON.parse(file) as { expo: { slug: string } };
  const config = appConfig({ config: { ...expo } } as Parameters<typeof appConfig>[0]);

  it('comes from app-name.json, wherever the config says it', () => {
    expect(config.name).toBe(appName.name);
    expect(config.slug).toBe('isitfoods');
    const text = JSON.stringify(config);
    expect(text).not.toContain('{app}');
    expect(text).toContain(`"cameraPermission":"${appName.name} uses the camera`);
    expect(text).toContain(`"photosPermission":"${appName.name} lets you add`);
  });

  it('is written nowhere else in app.json', () => {
    expect(file).not.toContain(appName.name);
    expect(file.match(/\{app\}/g)).toHaveLength(3);
  });
});
