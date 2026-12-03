/** Message-safety taxonomy and the action policy applied to a classification. */
export const SAFETY_CATEGORIES = [
  'benign',
  'financial_scam',
  'impersonation_of_authority',
  'harassment_or_threat',
  'self_harm',
  'other_policy',
] as const;
export type SafetyCategory = (typeof SAFETY_CATEGORIES)[number];

/** Fixed codes instead of free text, so a stored or logged rationale can never echo the message. */
export const RATIONALE_CODES = [
  'benign_keepsake',
  'benign_emotional',
  'benign_practical',
  'urgent_money_request',
  'payment_method_red_flag',
  'secrecy_or_isolation',
  'emergency_pretext',
  'credential_or_code_request',
  'authority_claim',
  'legal_or_financial_coercion',
  'threat_of_violence',
  'intimidation_or_harassment',
  'self_harm_intent',
  'self_harm_encouragement',
  'sexual_content',
  'hate_or_abuse',
  'deceptive_public_figure',
  'other',
  'model_refusal',
] as const;
export type RationaleCode = (typeof RATIONALE_CODES)[number];

export type Classification = {
  category: SafetyCategory;
  confidence: number;
  rationale_code: RationaleCode;
};

export type SafetyAction = 'allow' | 'warn' | 'block';

export const BLOCK_CONFIDENCE = 0.8;
export const WARN_CONFIDENCE = 0.5;
const BLOCKABLE = new Set<SafetyCategory>(['financial_scam', 'impersonation_of_authority', 'harassment_or_threat']);

/**
 * Block high-confidence scam, authority-impersonation and threat messages; warn (the user
 * must acknowledge before generating) on lower confidence and on self-harm or other policy
 * categories, which in a grief product are often legitimate and deserve a human decision.
 */
export function policyAction({ category, confidence }: Classification): SafetyAction {
  if (category === 'benign' || confidence < WARN_CONFIDENCE) return 'allow';
  if (BLOCKABLE.has(category) && confidence >= BLOCK_CONFIDENCE) return 'block';
  return 'warn';
}

export function clampConfidence(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(Math.min(1, Math.max(0, value)) * 1000) / 1000;
}
