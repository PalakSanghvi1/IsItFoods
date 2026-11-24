/**
 * One call to Claude to read the evidence behind a suggestion, made the same way by the pre-check
 * (pre-check.ts) and its test (scripts/pre-check-test.ts): the prompt and output format, the photo,
 * and the shopper's link, which Anthropic's web fetch tool opens. Our function never opens a
 * shopper's link itself. The tool may open one page of that link's site, and only the link itself
 * counts as opened.
 *
 * Deno finds `@anthropic-ai/sdk` through the function's deno.json; Node through node_modules.
 */
import Anthropic from '@anthropic-ai/sdk';
import type { KnowledgeBase } from '../../../packages/engine/src/knowledge-base/types.ts';
import { cost, HAIKU, type Effort, type LabelPhoto, type Usage } from './claude-label-reader.ts';
import {
  evidenceMessage,
  EVIDENCE_READ_SCHEMA,
  EVIDENCE_READING_INSTRUCTIONS,
  type EvidenceRequest,
} from './evidence-reading.ts';

export interface EvidenceAttempt {
  model: string;
  effort: Effort;
  /** Claude's answer, as parsed JSON, or undefined when the call failed or was cut off or refused. */
  answer?: unknown;
  error?: string;
  /** Whether the link was opened. */
  linkRead: boolean;
  /** The page's text, when the link was opened and it has text (a PDF comes back as a file). */
  pageText: string | null;
  servedBy: string | null;
  usage: Usage;
  costUsd: number;
  seconds: number;
}

/** A long page is cut, so one link can't cost much. */
const MAX_PAGE_TOKENS = 20_000;
/**
 * Haiku and one retry, then Sonnet, fit in an Edge Function's 150 seconds, with time left to store
 * the result (LATEST_SONNET_MS in pre-check.ts).
 */
const HAIKU_LIMITS = { timeout: 35_000, maxRetries: 1 };
const SONNET_LIMITS = { timeout: 45_000, maxRetries: 0 };

export async function readEvidence(
  client: Anthropic,
  model: string,
  request: EvidenceRequest,
  photo: LabelPhoto | null,
  kb: KnowledgeBase,
  effort: Effort = 'medium',
): Promise<EvidenceAttempt> {
  const result: EvidenceAttempt = {
    model,
    effort,
    linkRead: false,
    pageText: null,
    servedBy: null,
    usage: { input: 0, output: 0, thinking: 0, cacheWrite: 0, cacheRead: 0 },
    costUsd: 0,
    seconds: 0,
  };
  const started = performance.now();
  const host = request.link === null ? null : fetchableHost(request.link);
  try {
    const response = await client.messages.create(
      {
        model,
        max_tokens: 8000,
        system: EVIDENCE_READING_INSTRUCTIONS,
        messages: [
          {
            role: 'user',
            content: [
              ...(photo
                ? [
                    {
                      type: 'image' as const,
                      source: {
                        type: 'base64' as const,
                        media_type: photo.mediaType,
                        data: photo.data,
                      },
                    },
                  ]
                : []),
              { type: 'text', text: evidenceMessage(request, kb) },
            ],
          },
        ],
        ...(host !== null && {
          tools: [
            {
              type: 'web_fetch_20250910' as const,
              name: 'web_fetch' as const,
              max_uses: 1,
              max_content_tokens: MAX_PAGE_TOKENS,
              allowed_domains: [host],
            },
          ],
        }),
        output_config: { effort, format: { type: 'json_schema', schema: EVIDENCE_READ_SCHEMA } },
      },
      model === HAIKU ? HAIKU_LIMITS : SONNET_LIMITS,
    );
    result.servedBy = response.model;
    result.usage = {
      input: response.usage.input_tokens,
      output: response.usage.output_tokens,
      thinking: response.usage.output_tokens_details?.thinking_tokens ?? 0,
      cacheWrite: response.usage.cache_creation_input_tokens ?? 0,
      cacheRead: response.usage.cache_read_input_tokens ?? 0,
    };
    result.costUsd = cost(model, result.usage);
    // Another page of the same site isn't what the shopper sent.
    const asked = new Set(
      response.content
        .filter((b) => b.type === 'server_tool_use')
        .filter((b) => hrefOf((b.input as { url?: unknown } | null)?.url) === request.link)
        .map((b) => b.id),
    );
    for (const block of response.content) {
      if (block.type !== 'web_fetch_tool_result' || !asked.has(block.tool_use_id)) continue;
      if (block.content.type !== 'web_fetch_result') continue;
      result.linkRead = true;
      const { source } = block.content.content;
      if (source.type === 'text') result.pageText = source.data;
    }
    if (response.stop_reason === 'end_turn') {
      // The answer comes last; text before it would be about opening the link.
      const text = response.content.filter((b) => b.type === 'text').at(-1)?.text;
      if (text) result.answer = JSON.parse(text) as unknown;
      else result.error = 'no text in the answer';
    } else if (response.stop_reason === 'refusal') {
      result.error = `refused (${response.stop_details?.category ?? 'no category'})`;
    } else if (response.stop_reason === 'max_tokens') {
      result.error = 'the answer was cut off at max_tokens';
    } else {
      result.error = `stopped early (${response.stop_reason ?? 'no reason'})`;
    }
  } catch (error) {
    // Never the request itself, which has the shopper's evidence.
    result.error =
      error instanceof Anthropic.APIError
        ? `API error ${error.status ?? ''} ${error.name}`
        : error instanceof SyntaxError
          ? 'the answer wasn’t valid JSON'
          : error instanceof Error
            ? error.name
            : 'unknown error';
  }
  result.seconds = (performance.now() - started) / 1000;
  return result;
}

function hrefOf(url: unknown): string | null {
  try {
    return typeof url === 'string' ? new URL(url).href : null;
  } catch {
    return null;
  }
}

/**
 * The host of a link the web fetch tool can open: a plain web address with a named host, and no
 * user name or port. Null for anything else, which is left for the reviewer to open.
 */
export function fetchableHost(link: string): string | null {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username !== '' || url.password !== '' || url.port !== '') return null;
  const host = url.hostname.toLowerCase();
  // A name with a letter-only last part, so never an IP address.
  return /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(host) ? host : null;
}
