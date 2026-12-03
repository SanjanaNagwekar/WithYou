import { env } from 'cloudflare:workers';
import { parseProviderEnvironment } from '@/lib/config';
import { AppError } from '@/lib/errors';
import { CartesiaVoiceProvider } from '@/lib/providers/cartesia';
import { MockVoiceProvider } from '@/lib/providers/mock';
import type { VoiceProvider } from '@/lib/providers/voice-provider';

export function providerConfiguration() {
  return parseProviderEnvironment({
    CARTESIA_API_KEY: env.CARTESIA_API_KEY,
    CARTESIA_MODEL_ID: env.CARTESIA_MODEL_ID,
    WITHYOU_VOICE_PROVIDER: env.WITHYOU_VOICE_PROVIDER,
    WITHYOU_ALLOW_MOCK_PROVIDER: env.WITHYOU_ALLOW_MOCK_PROVIDER,
    WITHYOU_GENERATION_ENABLED: env.WITHYOU_GENERATION_ENABLED,
    WITHYOU_DAILY_GENERATION_LIMIT: env.WITHYOU_DAILY_GENERATION_LIMIT,
    WITHYOU_GLOBAL_DAILY_GENERATION_LIMIT: env.WITHYOU_GLOBAL_DAILY_GENERATION_LIMIT,
    WITHYOU_ATTESTED_DAILY_GENERATION_LIMIT: env.WITHYOU_ATTESTED_DAILY_GENERATION_LIMIT,
  });
}

export function isVoiceProviderConfigured(): boolean {
  const config = providerConfiguration();
  return (
    config.WITHYOU_GENERATION_ENABLED === 'true' &&
    (config.WITHYOU_VOICE_PROVIDER === 'mock' || Boolean(config.CARTESIA_API_KEY))
  );
}

export function voiceProviderMode(): 'cartesia' | 'mock' {
  return providerConfiguration().WITHYOU_VOICE_PROVIDER;
}

export function voiceProviderDescriptor(): { provider: 'cartesia' | 'mock'; model: string } {
  const config = providerConfiguration();
  return {
    provider: config.WITHYOU_VOICE_PROVIDER,
    model:
      config.WITHYOU_VOICE_PROVIDER === 'mock'
        ? 'deterministic-wav-v1'
        : config.CARTESIA_MODEL_ID,
  };
}

export function getVoiceProvider(): VoiceProvider {
  const config = providerConfiguration();
  if (config.WITHYOU_GENERATION_ENABLED !== 'true') {
    throw new AppError('Voice generation is temporarily paused by the app owner.', 503);
  }
  if (config.WITHYOU_VOICE_PROVIDER === 'mock') return new MockVoiceProvider();
  if (!config.CARTESIA_API_KEY) {
    throw new AppError(
      'Voice generation is not available yet. Your original recording is safely saved.',
      503,
    );
  }
  return new CartesiaVoiceProvider({ ...config, CARTESIA_API_KEY: config.CARTESIA_API_KEY });
}
