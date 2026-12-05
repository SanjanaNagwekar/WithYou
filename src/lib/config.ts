import { z } from 'zod';
import { AppError } from '@/lib/errors';

const optionalSecret = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().trim().min(1).optional(),
);

const providerEnvironmentSchema = z.object({
  CARTESIA_API_KEY: optionalSecret,
  CARTESIA_MODEL_ID: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/)
    .default('sonic-3.6'),
  WITHYOU_VOICE_PROVIDER: z.enum(['cartesia', 'mock']).default('cartesia'),
  WITHYOU_ALLOW_MOCK_PROVIDER: z.enum(['true', 'false']).default('false'),
  WITHYOU_GENERATION_ENABLED: z.enum(['true', 'false']).default('true'),
  WITHYOU_DAILY_GENERATION_LIMIT: z.coerce.number().int().min(1).max(100).default(30),
  WITHYOU_GLOBAL_DAILY_GENERATION_LIMIT: z.coerce.number().int().min(1).max(10000).default(300),
  // Per-voice cap for voices whose consent is attested rather than verified (ADR 0003).
  WITHYOU_ATTESTED_DAILY_GENERATION_LIMIT: z.coerce.number().int().min(1).max(100).default(10),
});

const audioMlEnvironmentSchema = z.object({
  WITHYOU_AUDIO_ML_PROVIDER: z.enum(['service', 'mock']).default('service'),
  WITHYOU_ALLOW_MOCK_AUDIO_ML: z.enum(['true', 'false']).default('false'),
  WITHYOU_AUDIO_ML_URL: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z
      .string()
      .trim()
      .url()
      .refine((value) => value.startsWith('https://') || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(value))
      .optional(),
  ),
  // Optional dedicated invoker key; falls back to the Translation service account.
  AUDIO_ML_SERVICE_ACCOUNT_JSON: optionalSecret,
  GOOGLE_TRANSLATE_SERVICE_ACCOUNT_JSON: optionalSecret,
});

const safetyEnvironmentSchema = z.object({
  ANTHROPIC_API_KEY: optionalSecret,
  WITHYOU_SAFETY_CLASSIFIER: z.enum(['anthropic', 'keyword']).default('anthropic'),
  WITHYOU_SAFETY_MODEL: z
    .string()
    .trim()
    .regex(/^claude-[a-z0-9-]{1,60}$/)
    .default('claude-opus-5-5'),
});

const translationEnvironmentSchema = z.object({
  GOOGLE_TRANSLATE_SERVICE_ACCOUNT_JSON: optionalSecret,
  WITHYOU_TRANSLATION_PROVIDER: z.enum(['google', 'mock']).default('google'),
  WITHYOU_ALLOW_MOCK_TRANSLATION: z.enum(['true', 'false']).default('false'),
});

const benchmarkEnvironmentSchema = z.object({
  ELEVENLABS_API_KEY: optionalSecret,
  ELEVENLABS_MODEL_ID: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/)
    .default('eleven_v4'),
});

const optionalUrl = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().trim().url().refine((value) => value.startsWith('http://') || value.startsWith('https://')).optional(),
);

const authEnvironmentSchema = z
  .object({
    BETTER_AUTH_SECRET: z.preprocess(
      (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
      z.string().min(32).optional(),
    ),
    BETTER_AUTH_URL: optionalUrl,
    GOOGLE_CLIENT_ID: optionalSecret,
    GOOGLE_CLIENT_SECRET: optionalSecret,
    RESEND_API_KEY: optionalSecret,
    AUTH_EMAIL_FROM: z.preprocess(
      (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
      z.string().trim().email().optional(),
    ),
    WITHYOU_ALLOW_UNVERIFIED_EMAIL_SIGNUP: z.enum(['true', 'false']).default('false'),
  })
  .superRefine((value, context) => {
    if (Boolean(value.GOOGLE_CLIENT_ID) !== Boolean(value.GOOGLE_CLIENT_SECRET)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['GOOGLE_CLIENT_ID'],
        message: 'Google OAuth credentials must be configured together.',
      });
    }
    if (Boolean(value.RESEND_API_KEY) !== Boolean(value.AUTH_EMAIL_FROM)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['RESEND_API_KEY'],
        message: 'Email delivery credentials must be configured together.',
      });
    }
  });

export type ProviderEnvironment = z.infer<typeof providerEnvironmentSchema>;
export type AudioMlEnvironment = z.infer<typeof audioMlEnvironmentSchema>;
export type SafetyEnvironment = z.infer<typeof safetyEnvironmentSchema>;
export type TranslationEnvironment = z.infer<typeof translationEnvironmentSchema>;
export type AuthEnvironment = z.infer<typeof authEnvironmentSchema>;
export type BenchmarkEnvironment = z.infer<typeof benchmarkEnvironmentSchema>;

export function parseProviderEnvironment(input: Record<string, unknown>): ProviderEnvironment {
  const result = providerEnvironmentSchema.safeParse(input);
  if (!result.success) {
    const fields = [...new Set(result.error.issues.map((issue) => issue.path.join('.')))]
      .filter(Boolean)
      .join(', ');
    throw new AppError(
      `Voice provider configuration is invalid${fields ? `: ${fields}` : ''}.`,
      503,
    );
  }
  if (
    result.data.WITHYOU_VOICE_PROVIDER === 'mock' &&
    result.data.WITHYOU_ALLOW_MOCK_PROVIDER !== 'true'
  ) {
    throw new AppError('The mock voice provider must be explicitly enabled.', 503);
  }
  return result.data;
}

export function parseTranslationEnvironment(
  input: Record<string, unknown>,
): TranslationEnvironment {
  const result = translationEnvironmentSchema.safeParse(input);
  if (!result.success) {
    const fields = [...new Set(result.error.issues.map((issue) => issue.path.join('.')))]
      .filter(Boolean)
      .join(', ');
    throw new AppError(
      `Translation provider configuration is invalid${fields ? `: ${fields}` : ''}.`,
      503,
    );
  }
  if (
    result.data.WITHYOU_TRANSLATION_PROVIDER === 'mock' &&
    result.data.WITHYOU_ALLOW_MOCK_TRANSLATION !== 'true'
  ) {
    throw new AppError('The mock translation provider must be explicitly enabled.', 503);
  }
  return result.data;
}

export function parseBenchmarkEnvironment(
  input: Record<string, unknown>,
): BenchmarkEnvironment {
  const result = benchmarkEnvironmentSchema.safeParse(input);
  if (!result.success) {
    const fields = [...new Set(result.error.issues.map((issue) => issue.path.join('.')))]
      .filter(Boolean)
      .join(', ');
    throw new AppError(
      `Benchmark provider configuration is invalid${fields ? `: ${fields}` : ''}.`,
      503,
    );
  }
  return result.data;
}

export function parseAuthEnvironment(input: Record<string, unknown>): AuthEnvironment {
  const result = authEnvironmentSchema.safeParse(input);
  if (!result.success) {
    const fields = [...new Set(result.error.issues.map((issue) => issue.path.join('.')))]
      .filter(Boolean)
      .join(', ');
    throw new AppError(`Authentication configuration is invalid${fields ? `: ${fields}` : ''}.`, 503);
  }
  return result.data;
}

function invalid(label: string, error: z.ZodError): AppError {
  const fields = [...new Set(error.issues.map((issue) => issue.path.join('.')))].filter(Boolean).join(', ');
  return new AppError(`${label} configuration is invalid${fields ? `: ${fields}` : ''}.`, 503);
}

export function parseAudioMlEnvironment(input: Record<string, unknown>): AudioMlEnvironment {
  const result = audioMlEnvironmentSchema.safeParse(input);
  if (!result.success) throw invalid('Audio check service', result.error);
  if (
    result.data.WITHYOU_AUDIO_ML_PROVIDER === 'mock' &&
    result.data.WITHYOU_ALLOW_MOCK_AUDIO_ML !== 'true'
  ) {
    throw new AppError('The mock audio check service must be explicitly enabled.', 503);
  }
  return result.data;
}

export function parseSafetyEnvironment(input: Record<string, unknown>): SafetyEnvironment {
  const result = safetyEnvironmentSchema.safeParse(input);
  if (!result.success) throw invalid('Message safety', result.error);
  return result.data;
}
