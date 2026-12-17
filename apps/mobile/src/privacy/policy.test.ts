import { afterEach, describe, expect, it, vi } from 'vitest';

const CONFIG = { config: { name: 'x', slug: 'x' } } as never;

/** app.config.ts and the app, with this address in privacy-policy.json. */
async function withAddress(url: string) {
  vi.resetModules();
  vi.doMock('../../privacy-policy.json', () => ({ default: { url } }));
  const { PRIVACY_POLICY_URL } = await import('./policy');
  const { default: appConfig } = await import('../../app.config');
  return { PRIVACY_POLICY_URL, build: () => appConfig(CONFIG) };
}

function onEas() {
  vi.stubEnv('EAS_BUILD', 'true');
  vi.stubEnv('EXPO_PUBLIC_SUPABASE_URL', 'https://project.supabase.co');
  vi.stubEnv('EXPO_PUBLIC_SUPABASE_KEY', 'sb_publishable_test');
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.doUnmock('../../privacy-policy.json');
});

describe('the privacy policy’s address', () => {
  it.each(['', '  ', 'example.com/privacy', 'http://example.com/privacy'])(
    'is no link, and stops a build on EAS, when it’s %j',
    async (url) => {
      const { PRIVACY_POLICY_URL, build } = await withAddress(url);
      expect(PRIVACY_POLICY_URL).toBeNull();
      // Expo Go and CI still run without it.
      expect(build).not.toThrow();
      onEas();
      expect(build).toThrow('The privacy policy has no address yet');
    },
  );

  it('is linked in the app once it’s published', async () => {
    const { PRIVACY_POLICY_URL, build } = await withAddress('https://example.com/privacy/');
    expect(PRIVACY_POLICY_URL).toBe('https://example.com/privacy/');
    onEas();
    expect(build).not.toThrow();
  });
});
