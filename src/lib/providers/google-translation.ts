import { AppError } from '@/lib/errors';
import type {
  TranslationInput,
  TranslationProvider,
  TranslationResult,
} from '@/lib/providers/translation-provider';
import { googleAccessToken, parseServiceAccount, type ServiceAccount } from '@/lib/providers/google-auth';

export class GoogleTranslationProvider implements TranslationProvider {
  private readonly credential: ServiceAccount;

  constructor(
    serviceAccountJson: string,
    private readonly fetchImplementation: typeof fetch = fetch,
  ) {
    this.credential = parseServiceAccount(serviceAccountJson, 'Google Translation');
  }

  async translate(input: TranslationInput): Promise<TranslationResult> {
    if (input.targetLanguage === input.sourceLanguage) {
      return { translatedText: input.text, provider: 'none' };
    }

    const token = await this.accessToken();
    const project = encodeURIComponent(this.credential.project_id);
    const response = await this.fetchImplementation(
      `https://translation.googleapis.com/v3/projects/${project}/locations/global:translateText`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          contents: [input.text],
          mimeType: 'text/plain',
          sourceLanguageCode: input.sourceLanguage,
          targetLanguageCode: input.targetLanguage,
        }),
        signal: AbortSignal.timeout(30000),
      },
    );

    if (!response.ok) throw translationError(response.status);
    const body = (await response.json()) as {
      translations?: Array<{ translatedText?: string }>;
    };
    const translatedText = body.translations?.[0]?.translatedText?.trim();
    if (!translatedText) {
      throw new AppError('The translation service returned an invalid translation.', 502);
    }
    return { translatedText, provider: 'google' };
  }

  private accessToken(): Promise<string> {
    return googleAccessToken(
      this.credential,
      'https://www.googleapis.com/auth/cloud-translation',
      this.fetchImplementation,
      translationError,
    );
  }
}

function translationError(status: number): AppError {
  if (status === 401 || status === 403) {
    return new AppError('Google Translation is not authorized. Please contact the app owner.', 503);
  }
  if (status === 429) {
    return new AppError('Translation is temporarily at its usage limit. Please try again later.', 429);
  }
  return new AppError('The message could not be translated. Please try again.', 502);
}
