import { AppError } from '@/lib/errors';

const UPLOAD_WINDOW_SECONDS = 60 * 60;
const UPLOAD_ATTEMPTS_PER_WINDOW = 20;

export async function enforceUploadLimit(
  request: Request,
  db: D1Database,
  owner: string,
): Promise<void> {
  const address =
    request.headers.get('cf-connecting-ip') ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown';
  const identity = await fingerprint(`${owner}:${address}`);
  const now = Math.floor(Date.now() / 1000);
  const boundary = now - UPLOAD_WINDOW_SECONDS;
  const result = await db
    .prepare(
      `INSERT INTO request_limits(key,count,window_start) VALUES(?,1,?)
       ON CONFLICT(key) DO UPDATE SET
         count=CASE WHEN request_limits.window_start<? THEN 1 ELSE request_limits.count+1 END,
         window_start=CASE WHEN request_limits.window_start<? THEN excluded.window_start ELSE request_limits.window_start END
       RETURNING count`,
    )
    .bind(`upload:${identity}`, now, boundary, boundary)
    .first<{ count: number }>();
  if ((result?.count ?? UPLOAD_ATTEMPTS_PER_WINDOW + 1) > UPLOAD_ATTEMPTS_PER_WINDOW) {
    throw new AppError('Too many recording uploads. Please try again later.', 429);
  }
}

/** Fixed-window counter in `request_limits`; returns the count after this request. */
async function increment(db: D1Database, key: string, windowSeconds: number): Promise<number> {
  const now = Math.floor(Date.now() / 1000);
  const boundary = now - windowSeconds;
  const result = await db
    .prepare(
      `INSERT INTO request_limits(key,count,window_start) VALUES(?,1,?)
       ON CONFLICT(key) DO UPDATE SET
         count=CASE WHEN request_limits.window_start<? THEN 1 ELSE request_limits.count+1 END,
         window_start=CASE WHEN request_limits.window_start<? THEN excluded.window_start ELSE request_limits.window_start END
       RETURNING count`,
    )
    .bind(key, now, boundary, boundary)
    .first<{ count: number }>();
  return result?.count ?? Number.POSITIVE_INFINITY;
}

export const PROVENANCE_CHECKS_PER_HOUR = 10;
export const PROVENANCE_CHECKS_PER_DAY_GLOBAL = 500;

/**
 * The public provenance checker has no account, so it is limited per one-way network
 * fingerprint and globally per day (the inference service costs money per call).
 */
export async function enforceProvenanceLimit(request: Request, db: D1Database): Promise<void> {
  const address =
    request.headers.get('cf-connecting-ip') ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown';
  const identity = await fingerprint(`provenance:${address}`);
  if ((await increment(db, `provenance:${identity}`, 3600)) > PROVENANCE_CHECKS_PER_HOUR) {
    throw new AppError('Too many checks from this network. Please try again in an hour.', 429);
  }
  if ((await increment(db, 'provenance:global', 86400)) > PROVENANCE_CHECKS_PER_DAY_GLOBAL) {
    throw new AppError('The checker has reached today’s capacity. Please try again tomorrow.', 429);
  }
}

async function fingerprint(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest).slice(0, 16), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}
