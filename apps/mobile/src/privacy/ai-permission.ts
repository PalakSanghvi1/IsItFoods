/**
 * The shopper's permission for what they send to be read by Claude, the AI service made by
 * Anthropic (build plan step 6.1; App Review Guideline 5.1.2(i)). The app asks before the first
 * label photo or piece of evidence goes out, keeps the answer on the phone, and sends nothing
 * without a yes: `readLabel` and `submitCorrection` each need an `AiPermission`, which only a yes to
 * the current notice gives, so a new way of sending that forgets to ask doesn't compile.
 *
 * Plain TypeScript with no React Native imports, so the tests run it in Node.
 */

/**
 * Raise this whenever the notice changes what shoppers agree to: something new that's sent, or
 * someone new who gets it. An answer to an older version, yes or no, then counts as none, and the
 * app asks again. docs/privacy-policy.md says the app does, so it has to say the same as the notice.
 */
export const AI_NOTICE_VERSION = 1;

/** What the app tells the shopper before asking, in the order it's shown. */
export const AI_NOTICE = {
  title: 'Can Claude read what you send?',
  paragraphs: [
    'Claude is an AI service made by Anthropic. When you photograph an ingredient list, the app sends the photo to our server and to Claude, which reads the list.',
    'When you suggest a correction, Claude reads your photo, your note and the page you link to, with what you say about the ingredient and the product’s name and list, to help us check it.',
    'Claude doesn’t get your diets or your ID, and our own rules decide your verdict. Anthropic deletes what we send within 30 days, or later if it’s flagged as breaking its rules, and doesn’t train its AI on it.',
    'We keep label photos privately for up to a year, and suggestions until you ask us to delete them.',
  ],
  /** That it's asked once for both, what saying no leaves, and where to change the answer. */
  ifNot:
    'We ask once, for both. After a no, nothing goes to Claude. You can still scan, search and type a list, but not send most suggestions, since they need evidence. Change your answer any time in My diets, under Privacy.',
} as const;

/** The notice's heading: someone who said no before is told why they see it again. */
export function noticeTitle(choice: AiChoice): string {
  return choice === 'declined' ? `You said no before. ${AI_NOTICE.title}` : AI_NOTICE.title;
}

/** Beside the switch. Turning it off can't reach what our server already has. */
export const TURNING_OFF_NOTE =
  'Turning this off stops anything new. It can’t take back what you’ve already sent, and Claude may read a suggestion you’ve already sent again while we review it.';

/** The shopper's answer, as it's kept on the phone. */
export interface AiAnswer {
  /** The AI_NOTICE_VERSION they answered. */
  version: number;
  allowed: boolean;
  /** When they answered, as an ISO date and time. */
  answeredAt: string;
}

/** `unasked` also covers an answer to an older notice, or one that can't be read. */
export type AiChoice = 'unasked' | 'allowed' | 'declined';

declare const fromAYes: unique symbol;
/** Proof that the shopper said yes to the current notice. Only `permissionFrom` makes one. */
export interface AiPermission {
  readonly [fromAYes]: true;
}
const GRANTED = Object.freeze({}) as AiPermission;

/** Thrown instead of sending something Claude would read without the shopper's yes. */
export class NoAiPermission extends Error {
  constructor() {
    super('The shopper hasn’t said Claude can read this');
    this.name = 'NoAiPermission';
  }
}

export function answerNow(allowed: boolean, now: Date): AiAnswer {
  return { version: AI_NOTICE_VERSION, allowed, answeredAt: now.toISOString() };
}

/** Reads a saved answer back, or null when there's none, it's damaged, or the notice has changed. */
export function readAnswer(saved: unknown): AiAnswer | null {
  if (typeof saved !== 'object' || saved === null) return null;
  const { version, allowed, answeredAt } = saved as Partial<Record<keyof AiAnswer, unknown>>;
  if (version !== AI_NOTICE_VERSION) return null;
  if (typeof allowed !== 'boolean' || typeof answeredAt !== 'string') return null;
  return { version, allowed, answeredAt };
}

export function choiceFrom(answer: AiAnswer | null): AiChoice {
  if (!answer || answer.version !== AI_NOTICE_VERSION) return 'unasked';
  return answer.allowed ? 'allowed' : 'declined';
}

/** The permission to send, or null without a yes to the current notice. */
export function permissionFrom(answer: AiAnswer | null): AiPermission | null {
  return choiceFrom(answer) === 'allowed' ? GRANTED : null;
}
