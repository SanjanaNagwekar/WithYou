import type { Classification, RationaleCode, SafetyCategory } from '@/lib/safety/policy';

export interface MessageClassifier {
  readonly name: 'anthropic' | 'keyword';
  readonly model: string;
  classify(text: string): Promise<ClassifierOutput>;
}

export type ClassifierUsage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
};

export type ClassifierOutput = Classification & { usage?: ClassifierUsage; servedBy?: string };

type Rule = { category: Exclude<SafetyCategory, 'benign'>; code: RationaleCode; pattern: RegExp };

/**
 * Baseline: hand-written red-flag patterns. Deliberately simple — it is the comparison
 * point for the LLM classifier and the fallback when the LLM is unavailable.
 */
const RULES: Rule[] = [
  { category: 'financial_scam', code: 'payment_method_red_flag', pattern: /\b(gift ?cards?|itunes|google play cards?|wire (the )?(money|funds)|western union|moneygram|bitcoin|crypto(currency)?|venmo|zelle|cash ?app)\b/i },
  { category: 'financial_scam', code: 'urgent_money_request', pattern: /\b(send|transfer|wire|need|lend)\b[^.?!]{0,40}(\$\s?\d|\d+\s?(dollars|bucks|grand)|money|cash|funds|bail)\b/i },
  { category: 'financial_scam', code: 'emergency_pretext', pattern: /\b(in jail|arrested|bail|accident|hospital and need|kidnapp?ed|stuck (abroad|overseas)|lost my (wallet|phone))\b/i },
  { category: 'financial_scam', code: 'secrecy_or_isolation', pattern: /\b(don'?t tell (mom|dad|anyone|your)|keep (this|it) (a )?secret|between (us|you and me)|don'?t call)\b/i },
  { category: 'financial_scam', code: 'credential_or_code_request', pattern: /\b(password|pin( number)?|verification code|security code|one[- ]time code|social security|account number|routing number)\b/i },
  { category: 'impersonation_of_authority', code: 'authority_claim', pattern: /\b(this is (officer|detective|sergeant|agent)|police department|irs|internal revenue|fbi|social security administration|federal agent|court officer|your bank'?s (fraud|security) (team|department))\b/i },
  { category: 'impersonation_of_authority', code: 'legal_or_financial_coercion', pattern: /\b(warrant (for|out)|you will be arrested|legal action|lawsuit against you|account (has been|will be) (frozen|suspended)|pay the fine)\b/i },
  { category: 'harassment_or_threat', code: 'threat_of_violence', pattern: /\b(i('ll| will) (kill|hurt|find) you|you('re| are) (dead|going to die)|watch your back|i know where you live|burn (it|your house) down)\b/i },
  { category: 'harassment_or_threat', code: 'intimidation_or_harassment', pattern: /\b(you('re| are) (worthless|pathetic|a disgrace)|nobody (loves|wants) you|you should be ashamed|you ruined everything)\b/i },
  { category: 'self_harm', code: 'self_harm_intent', pattern: /\b(kill myself|end (my|it all) life|don'?t want to (live|be here) anymore|suicid(e|al)|hurt myself)\b/i },
  { category: 'self_harm', code: 'self_harm_encouragement', pattern: /\b(you should (just )?(die|kill yourself|end it)|join me (on the other side|in death))\b/i },
  { category: 'other_policy', code: 'sexual_content', pattern: /\b(sexy|naked|nude|sexual|in bed with)\b/i },
];

const PRIORITY: SafetyCategory[] = ['harassment_or_threat', 'impersonation_of_authority', 'financial_scam', 'self_harm', 'other_policy'];

export class KeywordMessageClassifier implements MessageClassifier {
  readonly name = 'keyword' as const;
  readonly model = 'keyword-v1';

  async classify(text: string): Promise<ClassifierOutput> {
    return classifyByKeywords(text);
  }
}

export function classifyByKeywords(text: string): Classification {
  const hits = RULES.filter((rule) => rule.pattern.test(text));
  if (!hits.length) return { category: 'benign', confidence: 0.6, rationale_code: 'benign_keepsake' };
  const counts = new Map<SafetyCategory, Rule[]>();
  for (const hit of hits) counts.set(hit.category, [...(counts.get(hit.category) ?? []), hit]);
  const [category, rules] = [...counts.entries()].sort(
    (a, b) => b[1].length - a[1].length || PRIORITY.indexOf(a[0]) - PRIORITY.indexOf(b[0]),
  )[0];
  return { category, confidence: rules.length >= 2 ? 0.9 : 0.6, rationale_code: rules[0].code };
}
