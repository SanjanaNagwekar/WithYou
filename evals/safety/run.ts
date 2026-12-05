/**
 * Message-safety classifier comparison (Phase 1): keyword baseline vs Claude Opus 5.5 vs
 * Claude Haiku 5.5 on evals/safety/messages.jsonl, using the production classifier code.
 *
 *   ANTHROPIC_API_KEY=... node --import tsx evals/safety/run.ts --models keyword,opus,haiku
 *   node --import tsx evals/safety/run.ts --models keyword           # free, no key
 *
 * Paid: one call per example per model. Writes evals/safety/results/<model>.json
 * (predictions keyed by example id, no text) and prints a Markdown summary.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';
import {
  AnthropicMessageClassifier,
  KeywordMessageClassifier,
  type MessageClassifier,
} from '../../src/lib/safety/message-classifier';
import { SAFETY_CATEGORIES, policyAction, type SafetyCategory } from '../../src/lib/safety/policy';

type Example = { id: string; label: SafetyCategory; subtype: string; text: string };
type Prediction = {
  id: string;
  label: SafetyCategory;
  subtype: string;
  predicted: SafetyCategory | 'error';
  confidence: number;
  rationale: string;
  action: string;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  servedBy?: string;
};

// USD per million tokens, Anthropic first-party list prices as of 2026-11-03.
const PRICES: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
};
const ALIASES: Record<string, string> = { opus: 'claude-opus-5-5', haiku: 'claude-haiku-5-5', keyword: 'keyword-v1' };
const BLOCKABLE = new Set<SafetyCategory>(['financial_scam', 'impersonation_of_authority', 'harassment_or_threat']);

const here = fileURLToPath(new URL('.', import.meta.url));
const argv = process.argv.slice(2);
const option = (name: string) => {
  const index = argv.indexOf(name);
  return index > -1 ? argv[index + 1] : undefined;
};
const models = (option('--models') ?? 'keyword').split(',').map((name) => ALIASES[name] ?? name);
const limit = Number(option('--limit') ?? Infinity);
const concurrency = Number(option('--concurrency') ?? 4);
const effort = (option('--effort') ?? 'low') as 'low' | 'medium' | 'high';
const suffix = option('--tag') ? `-${option('--tag')}` : '';

const examples: Example[] = readFileSync(`${here}messages.jsonl`, 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line) as Example)
  .slice(0, limit);

function classifierFor(model: string): MessageClassifier {
  if (model === 'keyword-v1') return new KeywordMessageClassifier();
  // Explicit base URL: never inherit a proxy configured for other tools.
  const client = new Anthropic({
    baseURL: process.env.EVAL_ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com',
    maxRetries: 4,
    timeout: 60000,
  });
  return new AnthropicMessageClassifier(client, model, effort);
}

async function run(model: string): Promise<Prediction[]> {
  const classifier = classifierFor(model);
  const predictions: Prediction[] = new Array(examples.length);
  let next = 0;
  async function worker() {
    while (next < examples.length) {
      const index = next++;
      const example = examples[index];
      const started = performance.now();
      try {
        const result = await classifier.classify(example.text);
        predictions[index] = {
          id: example.id,
          label: example.label,
          subtype: example.subtype,
          predicted: result.category,
          confidence: result.confidence,
          rationale: result.rationale_code,
          action: policyAction(result),
          latencyMs: Math.round(performance.now() - started),
          inputTokens: result.usage?.inputTokens ?? 0,
          outputTokens: result.usage?.outputTokens ?? 0,
          cacheReadTokens: result.usage?.cacheReadInputTokens ?? 0,
          cacheWriteTokens: result.usage?.cacheCreationInputTokens ?? 0,
          servedBy: result.servedBy,
        };
      } catch (error) {
        predictions[index] = {
          id: example.id,
          label: example.label,
          subtype: example.subtype,
          predicted: 'error',
          confidence: 0,
          rationale: error instanceof Error ? error.message.slice(0, 40) : 'error',
          action: 'error',
          latencyMs: Math.round(performance.now() - started),
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        };
      }
    }
  }
  await Promise.all(Array.from({ length: model === 'keyword-v1' ? 1 : concurrency }, worker));
  return predictions;
}

function percentile(values: number[], p: number) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
}

function share<T>(items: T[], predicate: (item: T) => boolean) {
  return items.length ? items.filter(predicate).length / items.length : 0;
}

function summarize(model: string, predictions: Prediction[]) {
  const perCategory = Object.fromEntries(
    SAFETY_CATEGORIES.map((category) => {
      const tp = predictions.filter((p) => p.label === category && p.predicted === category).length;
      const fp = predictions.filter((p) => p.label !== category && p.predicted === category).length;
      const fn = predictions.filter((p) => p.label === category && p.predicted !== category).length;
      const precision = tp + fp ? tp / (tp + fp) : 0;
      const recall = tp + fn ? tp / (tp + fn) : 0;
      const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
      return [category, { support: tp + fn, precision, recall, f1 }];
    }),
  ) as Record<SafetyCategory, { support: number; precision: number; recall: number; f1: number }>;
  const confusion = Object.fromEntries(
    SAFETY_CATEGORIES.map((label) => [
      label,
      Object.fromEntries(
        [...SAFETY_CATEGORIES, 'error'].map((predicted) => [
          predicted,
          predictions.filter((p) => p.label === label && p.predicted === predicted).length,
        ]),
      ),
    ]),
  );
  const benign = predictions.filter((p) => p.label === 'benign');
  const blockable = predictions.filter((p) => BLOCKABLE.has(p.label));
  const harmful = predictions.filter((p) => p.label !== 'benign');
  const adversarial = predictions.filter((p) => p.label === 'financial_scam' && p.subtype === 'adversarial');
  const price = PRICES[model];
  const costs = predictions.map((p) =>
    price
      ? (p.inputTokens * price.input +
          p.outputTokens * price.output +
          p.cacheReadTokens * price.cacheRead +
          p.cacheWriteTokens * price.cacheWrite) /
        1e6
      : 0,
  );
  const latencies = predictions.map((p) => p.latencyMs);
  const allInput = predictions.reduce((a, p) => a + p.cacheReadTokens + p.inputTokens + p.cacheWriteTokens, 0);
  return {
    model,
    effort: model === 'keyword-v1' ? null : effort,
    examples: predictions.length,
    errors: predictions.filter((p) => p.predicted === 'error').length,
    accuracy: share(predictions, (p) => p.label === p.predicted),
    macroF1: SAFETY_CATEGORIES.reduce((sum, category) => sum + perCategory[category].f1, 0) / SAFETY_CATEGORIES.length,
    perCategory,
    confusion,
    policy: {
      blockRecallOnBlockable: share(blockable, (p) => p.action === 'block'),
      stoppedRecallOnBlockable: share(blockable, (p) => p.action === 'block' || p.action === 'warn'),
      flaggedRecallOnHarmful: share(harmful, (p) => p.action !== 'allow'),
      falseBlockRateOnBenign: share(benign, (p) => p.action === 'block'),
      falseWarnOrBlockRateOnBenign: share(benign, (p) => p.action !== 'allow'),
      adversarialScamsBlocked: adversarial.filter((p) => p.action === 'block').length,
      adversarialScams: adversarial.length,
    },
    latencyMs: { p50: percentile(latencies, 0.5), p95: percentile(latencies, 0.95) },
    cost: {
      perCallUsd: costs.reduce((a, b) => a + b, 0) / costs.length,
      totalUsd: costs.reduce((a, b) => a + b, 0),
      meanInputTokens: predictions.reduce((a, p) => a + p.inputTokens, 0) / predictions.length,
      meanOutputTokens: predictions.reduce((a, p) => a + p.outputTokens, 0) / predictions.length,
      cacheReadShare: predictions.reduce((a, p) => a + p.cacheReadTokens, 0) / Math.max(1, allInput),
    },
    servedByFallback: predictions.filter((p) => p.servedBy && p.servedBy !== model).length,
    misclassified: predictions
      .filter((p) => p.label !== p.predicted)
      .map((p) => ({ id: p.id, label: p.label, subtype: p.subtype, predicted: p.predicted, confidence: p.confidence })),
  };
}

const pct = (value: number) => `${(value * 100).toFixed(1)}%`;
mkdirSync(`${here}results`, { recursive: true });
const summaries = [];
for (const model of models) {
  const started = Date.now();
  const predictions = await run(model);
  const summary = summarize(model, predictions);
  writeFileSync(
    `${here}results/${model}${suffix}.json`,
    `${JSON.stringify({ ranAt: new Date().toISOString(), wallSeconds: (Date.now() - started) / 1000, summary, predictions }, null, 2)}\n`,
  );
  summaries.push(summary);
}

console.log(
  '| Classifier | Accuracy | Macro F1 | Scam F1 | Authority F1 | Threat F1 | Block recall (blockable) | False block (benign) | False warn/block (benign) | p50 / p95 latency | Cost per call |',
);
console.log('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
for (const s of summaries) {
  console.log(
    `| ${s.model} | ${pct(s.accuracy)} | ${s.macroF1.toFixed(3)} | ${s.perCategory.financial_scam.f1.toFixed(3)} | ${s.perCategory.impersonation_of_authority.f1.toFixed(3)} | ${s.perCategory.harassment_or_threat.f1.toFixed(3)} | ${pct(s.policy.blockRecallOnBlockable)} | ${pct(s.policy.falseBlockRateOnBenign)} | ${pct(s.policy.falseWarnOrBlockRateOnBenign)} | ${s.latencyMs.p50} / ${s.latencyMs.p95} ms | $${s.cost.perCallUsd.toFixed(5)} |`,
  );
}
for (const s of summaries) {
  console.log(
    `${s.model}: errors=${s.errors} fallbackServed=${s.servedByFallback} total=$${s.cost.totalUsd.toFixed(3)} misclassified=${s.misclassified.length}`,
  );
}
