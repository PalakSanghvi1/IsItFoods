import type { KnowledgeBase } from '../knowledge-base/types.ts';
import { validateKnowledgeBase } from '../knowledge-base/validate.ts';
import { validateRules, type SourceRule } from '../rules/rules.ts';

/**
 * The ingredient database as the app downloads it (build plan step 3.7): the knowledge base from
 * packages/engine/data and the verified brand and product rules, with a version that changes
 * whenever either does. `scripts/publish-knowledge-base.ts` publishes it, and the admin app publishes
 * new rules on the ingredient database that's published already; the app keeps the newest release it
 * has (at first, the one built from the copy it ships with), and asks the backend for a newer one by
 * sending its version.
 */

/**
 * The release format. Bump it when the knowledge base's or the rules' shape changes in a way an
 * older app can't read; the backend then keeps serving older apps the newest release in theirs.
 */
export const RELEASE_FORMAT = 1;

export interface KnowledgeBaseRelease {
  format: number;
  /** A fingerprint of the content: the same knowledge base and rules always give the same version. */
  version: string;
  knowledgeBase: KnowledgeBase;
  /** Active rules, by id. */
  rules: SourceRule[];
}

export type ReadResult =
  { release: KnowledgeBaseRelease; problems: [] } | { release: null; problems: string[] };

/**
 * A release of this knowledge base and these rules, in whatever order the rules and their labels
 * were read. It doesn't check them: readRelease does.
 */
export function buildRelease(
  kb: KnowledgeBase,
  rules: readonly SourceRule[],
): KnowledgeBaseRelease {
  const sorted = rules
    .map((rule) => ({
      ...rule,
      verifiedLabels: [...rule.verifiedLabels].sort((a, b) => inOrder(a.product, b.product)),
    }))
    .sort((a, b) => inOrder(a.id, b.id));
  return {
    format: RELEASE_FORMAT,
    version: releaseVersion(kb, sorted),
    knowledgeBase: kb,
    rules: sorted,
  };
}

/**
 * Checks a downloaded release before the app uses it: a format this engine reads, a knowledge
 * base and rules that pass the validators, and content that matches its version. Key order
 * doesn't matter, because the database stores JSON with its keys reordered.
 */
export function readRelease(value: unknown): ReadResult {
  const fail = (...problems: string[]): ReadResult => ({ release: null, problems });
  if (!isObject(value)) return fail('not a release');
  if (value.format !== RELEASE_FORMAT) {
    return fail(`format ${String(value.format)} isn't one this app reads (${RELEASE_FORMAT})`);
  }
  const kb = value.knowledgeBase;
  const missing = [
    'categories',
    'diets',
    'groups',
    'ingredients',
    'qualifiers',
    'descriptors',
  ].filter((key) => !isObject(kb) || !Array.isArray(kb[key]));
  if (missing.length > 0) return fail(`the knowledge base has no ${missing.join(', ')}`);
  if (!Array.isArray(value.rules)) return fail('no rules list');
  if (typeof value.version !== 'string') return fail('no version');

  const knowledgeBase = kb as unknown as KnowledgeBase;
  const rules = value.rules as SourceRule[];
  let problems: string[];
  try {
    problems = [...validateKnowledgeBase(knowledgeBase), ...validateRules(rules, knowledgeBase)];
  } catch (error) {
    // The validators expect the right shapes, and a damaged release may not have them.
    return fail(`the release is malformed: ${error instanceof Error ? error.message : error}`);
  }
  if (problems.length > 0) return fail(...problems);
  if (releaseVersion(knowledgeBase, rules) !== value.version) {
    return fail("the content doesn't match its version");
  }
  return {
    release: { format: RELEASE_FORMAT, version: value.version, knowledgeBase, rules },
    problems: [],
  };
}

function inOrder(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function releaseVersion(kb: KnowledgeBase, rules: readonly SourceRule[]): string {
  const text = canonicalJson({ format: RELEASE_FORMAT, knowledgeBase: kb, rules });
  return fnv1a(text, 0x811c9dc5) + fnv1a(text, 0x01000193);
}

/** JSON with every object's keys sorted, so the same content always gives the same text. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isObject(value)) {
    const entries = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}

/** 32-bit FNV-1a as 8 hex digits; two with different seeds make the version. */
function fnv1a(text: string, seed: number): string {
  let hash = seed >>> 0;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
