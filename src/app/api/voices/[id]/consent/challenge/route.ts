import { AppError, context, failure } from '@/lib/server';
import {
  CONSENT_CHALLENGE_TTL_MS,
  CONSENT_CHALLENGES_PER_HOUR,
  createConsentPhrase,
} from '@/lib/consent';
import { isAudioMlConfigured } from '@/lib/providers/audio-ml';

/** Issue a single-use, 10-minute spoken-consent phrase for one voice (ADR 0003). */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { db, owner } = await context(request, true);
    const { id } = await params;
    if (!isAudioMlConfigured()) throw new AppError('Consent verification is not available yet.', 503);

    const voice = await db
      .prepare(
        "SELECT v.id, (SELECT COUNT(*) FROM recordings r WHERE r.voice_id=v.id AND r.owner=v.owner AND r.kind='original') AS originals FROM voices v WHERE v.id=? AND v.owner=?",
      )
      .bind(id, owner)
      .first<{ id: string; originals: number }>();
    if (!voice) throw new AppError('Voice not found.', 404);
    if (!voice.originals) throw new AppError('Add a voice sample before verifying consent.');

    const hourAgo = new Date(Date.now() - 3600000).toISOString();
    const recent = await db
      .prepare('SELECT COUNT(*) AS n FROM consent_challenges WHERE owner=? AND created_at>?')
      .bind(owner, hourAgo)
      .first<{ n: number }>();
    if ((recent?.n ?? 0) >= CONSENT_CHALLENGES_PER_HOUR) {
      throw new AppError('Too many consent phrases requested. Please try again later.', 429);
    }

    const challengeId = crypto.randomUUID();
    const phrase = createConsentPhrase();
    const now = Date.now();
    const expiresAt = new Date(now + CONSENT_CHALLENGE_TTL_MS).toISOString();
    await db.batch([
      // Only the newest phrase for a voice stays valid.
      db
        .prepare('UPDATE consent_challenges SET used_at=? WHERE owner=? AND voice_id=? AND used_at IS NULL')
        .bind(new Date(now).toISOString(), owner, id),
      db
        .prepare(
          'INSERT INTO consent_challenges(id,owner,voice_id,phrase,expires_at,used_at,created_at) VALUES(?,?,?,?,?,NULL,?)',
        )
        .bind(challengeId, owner, id, phrase, expiresAt, new Date(now).toISOString()),
    ]);
    return Response.json(
      { challengeId, phrase, expiresAt },
      { status: 201, headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    return failure(error);
  }
}
