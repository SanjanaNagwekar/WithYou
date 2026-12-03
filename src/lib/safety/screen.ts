import Anthropic from '@anthropic-ai/sdk';
import { env } from 'cloudflare:workers';
import { parseSafetyEnvironment } from '@/lib/config';
import { AnthropicMessageClassifier, KeywordMessageClassifier } from '@/lib/safety/message-classifier';
import { policyAction, type Classification, type SafetyAction } from '@/lib/safety/policy';

export type Screening = Classification & {
  action: SafetyAction;
  classifier: 'anthropic' | 'keyword' | 'keyword-fallback';
  model: string;
  latencyMs: number;
};

export function safetyConfiguration() {
  return parseSafetyEnvironment({
    ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY,
    WITHYOU_SAFETY_CLASSIFIER: env.WITHYOU_SAFETY_CLASSIFIER,
    WITHYOU_SAFETY_MODEL: env.WITHYOU_SAFETY_MODEL,
  });
}

/**
 * Classify a keepsake message. If the LLM classifier is not configured or fails, fall back
 * to the keyword baseline (product-owner decision) and label the result so the fallback
 * rate is visible in `safety_events`.
 */
export async function screenMessage(text: string): Promise<Screening> {
  const config = safetyConfiguration();
  const started = Date.now();
  const keyword = new KeywordMessageClassifier();
  const finish = (result: Classification, classifier: Screening['classifier'], model: string): Screening => ({
    category: result.category,
    confidence: result.confidence,
    rationale_code: result.rationale_code,
    action: policyAction(result),
    classifier,
    model,
    latencyMs: Date.now() - started,
  });

  if (config.WITHYOU_SAFETY_CLASSIFIER === 'keyword') return finish(await keyword.classify(text), 'keyword', keyword.model);
  if (!config.ANTHROPIC_API_KEY) return finish(await keyword.classify(text), 'keyword-fallback', keyword.model);

  const classifier = new AnthropicMessageClassifier(
    new Anthropic({ apiKey: config.ANTHROPIC_API_KEY, timeout: 20000, maxRetries: 1 }),
    config.WITHYOU_SAFETY_MODEL,
  );
  try {
    const result = await classifier.classify(text);
    return finish(result, 'anthropic', result.servedBy ?? classifier.model);
  } catch {
    return finish(await keyword.classify(text), 'keyword-fallback', keyword.model);
  }
}
