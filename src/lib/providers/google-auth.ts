import { AppError } from '@/lib/errors';

/**
 * Google service-account authentication for Workers (no Node SDK): an RS256-signed
 * JWT assertion exchanged at Google's token endpoint. Used for OAuth access tokens
 * (Cloud Translation) and for ID tokens scoped to a Cloud Run service (audio-ml IAM).
 */
export type ServiceAccount = {
  project_id: string;
  client_email: string;
  private_key: string;
  token_uri?: string;
};

type CachedToken = { value: string; expiresAt: number };
const tokenCache = new Map<string, CachedToken>();
const REFRESH_MARGIN_MS = 60_000;

export function parseServiceAccount(value: string, label = 'Google Cloud'): ServiceAccount {
  try {
    const parsed = JSON.parse(value) as Partial<ServiceAccount>;
    if (
      typeof parsed.project_id !== 'string' ||
      !parsed.project_id ||
      typeof parsed.client_email !== 'string' ||
      !parsed.client_email ||
      typeof parsed.private_key !== 'string' ||
      !parsed.private_key.includes('BEGIN PRIVATE KEY')
    ) {
      throw new Error('missing service-account fields');
    }
    return parsed as ServiceAccount;
  } catch {
    throw new AppError(`${label} credentials are invalid.`, 503);
  }
}

type TokenRequest = {
  credential: ServiceAccount;
  claims: Record<string, unknown>;
  read: (body: Record<string, unknown>) => string | undefined;
  cacheKey: string;
  fetchImplementation: typeof fetch;
  onHttpError: (status: number) => AppError;
};

async function exchange({ credential, claims, read, cacheKey, fetchImplementation, onHttpError }: TokenRequest) {
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now() + REFRESH_MARGIN_MS) return cached.value;

  const tokenUri = credential.token_uri || 'https://oauth2.googleapis.com/token';
  const issuedAt = Math.floor(Date.now() / 1000);
  const assertion = await signAssertion(credential, {
    iss: credential.client_email,
    aud: tokenUri,
    iat: issuedAt,
    exp: issuedAt + 3600,
    ...claims,
  });
  const response = await fetchImplementation(tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw onHttpError(response.status);
  const body = (await response.json()) as Record<string, unknown>;
  const value = read(body);
  if (!value) throw onHttpError(502);
  const lifetime = typeof body.expires_in === 'number' ? body.expires_in : 3600;
  tokenCache.set(cacheKey, { value, expiresAt: Date.now() + Math.max(60, lifetime) * 1000 });
  return value;
}

/** OAuth 2.0 access token for a Google API scope. */
export function googleAccessToken(
  credential: ServiceAccount,
  scope: string,
  fetchImplementation: typeof fetch,
  onHttpError: (status: number) => AppError,
): Promise<string> {
  return exchange({
    credential,
    claims: { scope },
    read: (body) => (typeof body.access_token === 'string' ? body.access_token : undefined),
    cacheKey: `access:${credential.client_email}:${scope}`,
    fetchImplementation,
    onHttpError,
  });
}

/** Google-signed ID token whose audience is a Cloud Run service URL (roles/run.invoker). */
export function googleIdToken(
  credential: ServiceAccount,
  audience: string,
  fetchImplementation: typeof fetch,
  onHttpError: (status: number) => AppError,
): Promise<string> {
  return exchange({
    credential,
    claims: { target_audience: audience },
    read: (body) => (typeof body.id_token === 'string' ? body.id_token : undefined),
    cacheKey: `id:${credential.client_email}:${audience}`,
    fetchImplementation,
    onHttpError,
  });
}

export function clearGoogleTokenCache() {
  tokenCache.clear();
}

async function signAssertion(credential: ServiceAccount, claims: Record<string, unknown>): Promise<string> {
  const unsigned = `${base64UrlJson({ alg: 'RS256', typ: 'JWT' })}.${base64UrlJson(claims)}`;
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemBytes(credential.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned));
  return `${unsigned}.${base64Url(new Uint8Array(signature))}`;
}

function pemBytes(value: string): ArrayBuffer {
  const base64 = value
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s/g, '');
  const binary = atob(base64);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0)).buffer;
}

function base64UrlJson(value: unknown): string {
  return base64Url(new TextEncoder().encode(JSON.stringify(value)));
}

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}
