import { AppError, context, failure } from '@/lib/server';
import { CONSENT_ATTEMPTS_PER_DAY } from '@/lib/consent';
import { getAudioMlClient } from '@/lib/providers/audio-ml';
import { getVoiceProvider } from '@/lib/providers';
import { assertRequestSize, isValidAudioFile, validatedAudioMime } from '@/lib/validation';

type VoiceRow = {
  id: string;
  voice_id: string | null;
  clone_recording_id: string | null;
  consent_evidence_key: string | null;
};

/**
 * Verify a spoken consent phrase: consume the challenge (single use), compare the clip
 * with the voice sample (words + speaker), and on success upgrade the voice to `verified`,
 * binding consent to that exact sample and keeping the clip as private evidence.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { db, owner, bucket } = await context(request, true);
    assertRequestSize(request.headers.get('content-length'), 'Please keep the consent recording under 15 MB.');
    const { id } = await params;

    const voice = await db
      .prepare('SELECT id,voice_id,clone_recording_id,consent_evidence_key FROM voices WHERE id=? AND owner=?')
      .bind(id, owner)
      .first<VoiceRow>();
    if (!voice) throw new AppError('Voice not found.', 404);

    const dayAgo = new Date(Date.now() - 86400000).toISOString();
    const attempts = await db
      .prepare('SELECT COUNT(*) AS n FROM consent_attempts WHERE owner=? AND voice_id=? AND created_at>?')
      .bind(owner, id, dayAgo)
      .first<{ n: number }>();
    if ((attempts?.n ?? 0) >= CONSENT_ATTEMPTS_PER_DAY) {
      throw new AppError('Too many consent attempts for this voice today. Please try again tomorrow.', 429);
    }

    const data = await request.formData();
    const challengeId = String(data.get('challengeId') || '');
    const audio = data.get('audio');
    if (!challengeId) throw new AppError('Request a consent phrase first.');
    if (!isValidAudioFile(audio)) throw new AppError('Record the consent phrase, then try again.');
    const consentBytes = await audio.arrayBuffer();
    const consentMime = validatedAudioMime(audio, consentBytes);

    // Atomically consume the challenge: a used or expired phrase can never be verified.
    const now = new Date().toISOString();
    const challenge = await db
      .prepare(
        'UPDATE consent_challenges SET used_at=? WHERE id=? AND owner=? AND voice_id=? AND used_at IS NULL AND expires_at>? RETURNING phrase',
      )
      .bind(now, challengeId, owner, id, now)
      .first<{ phrase: string }>();
    if (!challenge) {
      throw new AppError('This consent phrase has expired or was already used. Please request a new one.', 409);
    }

    const reference = await db
      .prepare(
        "SELECT id,object_key,mime FROM recordings WHERE voice_id=? AND owner=? AND kind='original' ORDER BY created_at DESC LIMIT 1",
      )
      .bind(id, owner)
      .first<{ id: string; object_key: string; mime: string }>();
    if (!reference) throw new AppError('Add a voice sample before verifying consent.');
    const referenceObject = await bucket.get(reference.object_key);
    if (!referenceObject) throw new AppError('The voice sample is unavailable. Please replace it and try again.', 409);

    const result = await getAudioMlClient().verifyConsent({
      consent: { audio: consentBytes, mime: consentMime },
      reference: { audio: await referenceObject.arrayBuffer(), mime: reference.mime },
      expectedPhrase: challenge.phrase,
      language: 'en',
    });

    const attemptStatement = db
      .prepare(
        'INSERT INTO consent_attempts(id,owner,voice_id,challenge_id,reference_recording_id,passed,transcript_score,speaker_similarity,reasons,asr_model,speaker_model,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
      )
      .bind(
        crypto.randomUUID(),
        owner,
        id,
        challengeId,
        reference.id,
        result.passed ? 1 : 0,
        result.transcriptScore,
        result.speakerSimilarity,
        result.reasons.join(','),
        result.models.asr,
        result.models.speaker,
        now,
      );

    if (!result.passed) {
      // Failed clips are not kept.
      await attemptStatement.run();
      return Response.json(
        {
          passed: false,
          reasons: result.reasons,
          transcriptScore: result.transcriptScore,
          speakerSimilarity: result.speakerSimilarity,
        },
        { headers: { 'Cache-Control': 'no-store' } },
      );
    }

    // A clone made from a different sample was never covered by this consent: remove it
    // so the next keepsake clones from the verified sample.
    const cloneCovered = voice.voice_id !== null && voice.clone_recording_id === reference.id;
    if (voice.voice_id && !cloneCovered) {
      const variants = await db
        .prepare('SELECT provider_voice_id FROM voice_variants WHERE voice_id=? AND owner=?')
        .bind(id, owner)
        .all<{ provider_voice_id: string }>();
      const provider = getVoiceProvider();
      for (const variant of variants.results) await provider.deleteVoice(variant.provider_voice_id);
      await provider.deleteVoice(voice.voice_id);
    }

    const evidenceKey = `${owner}/consent/${crypto.randomUUID()}`;
    await bucket.put(evidenceKey, consentBytes, { httpMetadata: { contentType: consentMime } });
    try {
      await db.batch([
        attemptStatement,
        db
          .prepare(
            `UPDATE voices SET consent_tier='verified',consent_verified_at=?,consent_similarity=?,consent_transcript_score=?,
             consent_reference_recording_id=?,consent_evidence_key=?${cloneCovered ? '' : ',voice_id=NULL,clone_recording_id=NULL'}
             WHERE id=? AND owner=?`,
          )
          .bind(now, result.speakerSimilarity, result.transcriptScore, reference.id, evidenceKey, id, owner),
        ...(cloneCovered
          ? []
          : [db.prepare('DELETE FROM voice_variants WHERE voice_id=? AND owner=?').bind(id, owner)]),
      ]);
    } catch (error) {
      await bucket.delete(evidenceKey);
      throw error;
    }
    if (voice.consent_evidence_key) await bucket.delete(voice.consent_evidence_key).catch(() => {});

    return Response.json(
      {
        passed: true,
        reasons: [],
        transcriptScore: result.transcriptScore,
        speakerSimilarity: result.speakerSimilarity,
        verifiedAt: now,
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    return failure(error);
  }
}
