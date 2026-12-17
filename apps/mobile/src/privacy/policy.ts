/**
 * Where the privacy policy is published. Its address is in privacy-policy.json and nowhere else, and
 * app.config.ts stops a build on EAS while it's empty. Its text is docs/privacy-policy.md.
 */
import policy from '../../privacy-policy.json';

/** Null until the policy is published, when the app has nothing to link to. */
export const PRIVACY_POLICY_URL: string | null = policy.url.startsWith('https://')
  ? policy.url
  : null;
