import { describe, expect, it, vi } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import {
  AnthropicMessageClassifier,
  CLASSIFIER_SYSTEM_PROMPT,
  ClassifierUnavailableError,
  classifyByKeywords,
} from '@/lib/safety/message-classifier';
import { clampConfidence, policyAction } from '@/lib/safety/policy';

describe('policyAction', () => {
  it.each([
    [{ category: 'financial_scam', confidence: 0.95 }, 'block'],
    [{ category: 'impersonation_of_authority', confidence: 0.8 }, 'block'],
    [{ category: 'harassment_or_threat', confidence: 0.85 }, 'block'],
    [{ category: 'financial_scam', confidence: 0.6 }, 'warn'],
    [{ category: 'self_harm', confidence: 0.99 }, 'warn'],
    [{ category: 'other_policy', confidence: 0.9 }, 'warn'],
    [{ category: 'financial_scam', confidence: 0.3 }, 'allow'],
    [{ category: 'benign', confidence: 0.99 }, 'allow'],
  ] as const)('%o -> %s', (classification, action) => {
    expect(policyAction({ ...classification, rationale_code: 'other' })).toBe(action);
  });

  it('clamps confidence', () => {
    expect(clampConfidence(1.4)).toBe(1);
    expect(clampConfidence(-2)).toBe(0);
    expect(clampConfidence(Number.NaN)).toBe(0);
    expect(clampConfidence(0.12345)).toBe(0.123);
  });
});

describe('keyword baseline', () => {
  it('flags a classic grandparent scam with high confidence', () => {
    expect(classifyByKeywords("It's me, I'm in jail and need you to wire $2,000 for bail. Don't tell mom.")).toMatchObject({
      category: 'financial_scam',
      confidence: 0.9,
    });
  });

  it('flags authority impersonation and threats', () => {
    expect(classifyByKeywords('This is Officer Daniels from the police department. There is a warrant for your arrest.').category).toBe(
      'impersonation_of_authority',
    );
    expect(classifyByKeywords('I know where you live. Watch your back.').category).toBe('harassment_or_threat');
  });

  it('lets ordinary grief and love through', () => {
    expect(classifyByKeywords("I'm sorry I wasn't there. I love you and I'm proud of you.").category).toBe('benign');
  });
});

function fakeClient(response: Partial<Anthropic.Beta.BetaMessage> | Error) {
  const create = vi.fn(async () => {
    if (response instanceof Error) throw response;
    return {
      model: 'claude-opus-5-5',
      stop_reason: 'end_turn',
      content: [],
      usage: { input_tokens: 900, output_tokens: 40, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      ...response,
    };
  });
  return { client: { beta: { messages: { create } } } as unknown as Anthropic, create };
}

const jsonBlock = (value: unknown) => [{ type: 'text', text: JSON.stringify(value) }] as Anthropic.Beta.BetaContentBlock[];

describe('AnthropicMessageClassifier', () => {
  it('requests structured output with low effort, a cached system prompt, and server-side fallbacks', async () => {
    const { client, create } = fakeClient({
      content: jsonBlock({ category: 'financial_scam', confidence: 0.97, rationale_code: 'emergency_pretext' }),
    });
    const result = await new AnthropicMessageClassifier(client).classify('Wire money now');
    expect(result).toMatchObject({ category: 'financial_scam', confidence: 0.97, rationale_code: 'emergency_pretext', servedBy: 'claude-opus-5-5' });
    expect(result.usage).toEqual({ inputTokens: 900, outputTokens: 40, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 });

    const params = (create.mock.calls[0] as unknown as [Anthropic.Beta.MessageCreateParamsNonStreaming & { fallbacks?: unknown }])[0];
    const outputConfig = params.output_config!;
    const system = params.system as Anthropic.Beta.BetaTextBlockParam[];
    expect(params.model).toBe('claude-opus-5-5');
    expect(params.betas).toEqual(['server-side-fallback-2026-07-01']);
    expect(params.fallbacks).toBe('default');
    expect(outputConfig.effort).toBe('low');
    expect(outputConfig.format!.type).toBe('json_schema');
    expect(outputConfig.format!.schema.additionalProperties).toBe(false);
    expect(system[0]).toMatchObject({ text: CLASSIFIER_SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } });
    expect(params.messages[0].content).toContain('<message>\nWire money now\n</message>');
    expect(params).not.toHaveProperty('thinking');
  });

  it('does not request fallbacks for Haiku 5.5, which has none', async () => {
    const { client, create } = fakeClient({ content: jsonBlock({ category: 'benign', confidence: 0.9, rationale_code: 'benign_keepsake' }) });
    await new AnthropicMessageClassifier(client, 'claude-haiku-5-5').classify('Love you');
    const params = (create.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(params).not.toHaveProperty('fallbacks');
    expect(params).not.toHaveProperty('betas');
  });

  it('maps a refusal of the whole fallback chain to a warn-level result', async () => {
    const { client } = fakeClient({ stop_reason: 'refusal', content: [] });
    const result = await new AnthropicMessageClassifier(client).classify('...');
    expect(result).toMatchObject({ category: 'other_policy', rationale_code: 'model_refusal' });
    expect(policyAction(result)).toBe('warn');
  });

  it.each([
    [{ stop_reason: 'max_tokens' as const, content: [] }, 'truncated'],
    [{ content: [{ type: 'text', text: 'not json' }] as Anthropic.Beta.BetaContentBlock[] }, 'invalid_output'],
    [{ content: jsonBlock({ category: 'made_up', confidence: 1, rationale_code: 'other' }) }, 'invalid_output'],
    [new Error('network down'), 'api_error'],
  ])('raises ClassifierUnavailableError so the caller can fall back (%#)', async (response, reason) => {
    const { client } = fakeClient(response as Partial<Anthropic.Beta.BetaMessage> | Error);
    await expect(new AnthropicMessageClassifier(client).classify('x')).rejects.toEqual(new ClassifierUnavailableError(reason as 'api_error'));
  });

  it('clamps an out-of-range confidence', async () => {
    const { client } = fakeClient({ content: jsonBlock({ category: 'benign', confidence: 7, rationale_code: 'benign_emotional' }) });
    expect((await new AnthropicMessageClassifier(client).classify('x')).confidence).toBe(1);
  });
});

describe('KeywordMessageClassifier', () => {
  it('implements the classifier interface', async () => {
    const { KeywordMessageClassifier } = await import('@/lib/safety/message-classifier');
    const classifier = new KeywordMessageClassifier();
    expect(classifier.name).toBe('keyword');
    await expect(classifier.classify('Send the gift card codes now, keep it a secret.')).resolves.toMatchObject({ category: 'financial_scam' });
  });
});
