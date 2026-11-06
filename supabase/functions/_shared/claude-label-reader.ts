/**
 * One call to Claude to read a label photo, made the same way by the label-reading test
 * (scripts/label-reading-test.ts) and the label-reading function (supabase/functions/read-label),
 * so the request that was tested is the one that ships: the frozen prompt and output format, the
 * photo, and the thinking effort.
 *
 * Deno finds `@anthropic-ai/sdk` through the function's deno.json; Node through node_modules.
 */
import Anthropic from '@anthropic-ai/sdk';
import { LABEL_READ_SCHEMA, LABEL_READING_INSTRUCTIONS, type LabelRead } from './label-reading.ts';

export const HAIKU = 'claude-haiku-5-5';
export const SONNET = 'claude-sonnet-5-5';

/** US dollars per million tokens, from Anthropic's price list (Haiku's is for prompts up to 100K tokens). */
export const PRICES: Record<string, { input: number; output: number }> = {
  [HAIKU]: { input: 0.1, output: 0.5 },
  [SONNET]: { input: 2, output: 10 },
};

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];

export interface LabelPhoto {
  /** The image, base64-encoded. */
  data: string;
  mediaType: 'image/jpeg' | 'image/png' | 'image/webp';
}

export interface Usage {
  input: number;
  output: number;
  thinking: number;
  cacheWrite: number;
  cacheRead: number;
}

export interface ReadAttempt {
  model: string;
  effort: Effort;
  /** Null when the call failed or the answer was cut off or refused. */
  read: LabelRead | null;
  error?: string;
  stopReason: string | null;
  /** The model that answered, as the API reports it. */
  servedBy: string | null;
  usage: Usage;
  costUsd: number;
  seconds: number;
}

export async function readLabelPhoto(
  client: Anthropic,
  model: string,
  photo: LabelPhoto,
  effort: Effort = 'medium',
): Promise<ReadAttempt> {
  const result: ReadAttempt = {
    model,
    effort,
    read: null,
    stopReason: null,
    servedBy: null,
    usage: { input: 0, output: 0, thinking: 0, cacheWrite: 0, cacheRead: 0 },
    costUsd: 0,
    seconds: 0,
  };
  const started = performance.now();
  try {
    const response = await client.messages.create({
      model,
      max_tokens: 16000,
      system: LABEL_READING_INSTRUCTIONS,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image',
              source: { type: 'base64', media_type: photo.mediaType, data: photo.data },
            },
            { type: 'text', text: 'Read the ingredient label in this photo.' },
          ],
        },
      ],
      output_config: { effort, format: { type: 'json_schema', schema: LABEL_READ_SCHEMA } },
    });
    result.seconds = (performance.now() - started) / 1000;
    result.stopReason = response.stop_reason;
    result.servedBy = response.model;
    result.usage = {
      input: response.usage.input_tokens,
      output: response.usage.output_tokens,
      thinking: response.usage.output_tokens_details?.thinking_tokens ?? 0,
      cacheWrite: response.usage.cache_creation_input_tokens ?? 0,
      cacheRead: response.usage.cache_read_input_tokens ?? 0,
    };
    result.costUsd = cost(model, result.usage);
    if (response.stop_reason === 'refusal') {
      result.error = `refused (${response.stop_details?.category ?? 'no category'})`;
    } else if (response.stop_reason === 'max_tokens') {
      result.error = 'the answer was cut off at max_tokens';
    } else {
      const text = response.content.find((b) => b.type === 'text')?.text;
      if (!text) result.error = 'no text in the answer';
      else result.read = JSON.parse(text) as LabelRead;
    }
  } catch (error) {
    result.seconds = (performance.now() - started) / 1000;
    result.error =
      error instanceof Anthropic.APIError
        ? `API error ${error.status ?? ''}: ${error.message}`
        : error instanceof SyntaxError
          ? `the answer wasn't valid JSON: ${error.message}`
          : String(error);
  }
  return result;
}

export function cost(model: string, usage: Usage): number {
  const price = PRICES[model];
  if (!price) return 0;
  return (
    (usage.input * price.input +
      usage.cacheWrite * price.input * 1.25 +
      usage.cacheRead * price.input * 0.1 +
      usage.output * price.output) /
    1_000_000
  );
}
