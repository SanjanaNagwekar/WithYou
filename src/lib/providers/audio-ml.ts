import { env } from 'cloudflare:workers';
import { parseAudioMlEnvironment } from '@/lib/config';
import { AppError } from '@/lib/errors';
import { MockAudioMlClient, ServiceAudioMlClient, type AudioMlClient } from '@/lib/providers/audio-ml-client';

export type { AudioMlClient } from '@/lib/providers/audio-ml-client';

export function audioMlConfiguration() {
  return parseAudioMlEnvironment({
    WITHYOU_AUDIO_ML_PROVIDER: env.WITHYOU_AUDIO_ML_PROVIDER,
    WITHYOU_ALLOW_MOCK_AUDIO_ML: env.WITHYOU_ALLOW_MOCK_AUDIO_ML,
    WITHYOU_AUDIO_ML_URL: env.WITHYOU_AUDIO_ML_URL,
    AUDIO_ML_SERVICE_ACCOUNT_JSON: env.AUDIO_ML_SERVICE_ACCOUNT_JSON,
    GOOGLE_TRANSLATE_SERVICE_ACCOUNT_JSON: env.GOOGLE_TRANSLATE_SERVICE_ACCOUNT_JSON,
  });
}

export function isAudioMlConfigured(): boolean {
  const config = audioMlConfiguration();
  return config.WITHYOU_AUDIO_ML_PROVIDER === 'mock' || Boolean(config.WITHYOU_AUDIO_ML_URL);
}

export function getAudioMlClient(): AudioMlClient {
  const config = audioMlConfiguration();
  if (config.WITHYOU_AUDIO_ML_PROVIDER === 'mock') return new MockAudioMlClient();
  if (!config.WITHYOU_AUDIO_ML_URL) {
    throw new AppError('Voice safety checks are not configured yet.', 503);
  }
  return new ServiceAudioMlClient(
    config.WITHYOU_AUDIO_ML_URL,
    config.AUDIO_ML_SERVICE_ACCOUNT_JSON ?? config.GOOGLE_TRANSLATE_SERVICE_ACCOUNT_JSON,
  );
}
