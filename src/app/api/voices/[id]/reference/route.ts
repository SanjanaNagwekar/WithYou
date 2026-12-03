import { AppError, context, failure } from '@/lib/server';
import { assertRequestSize, isValidAudioFile, validatedAudioMime } from '@/lib/validation';
import { getVoiceProvider } from '@/lib/providers';
import { enforceUploadLimit } from '@/lib/request-limits';
import { DOWNGRADE_CONSENT_SQL } from '@/lib/consent';

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { db, owner, bucket } = await context(request, true);
    assertRequestSize(request.headers.get('content-length'), 'Please choose a recording under 15 MB.');

    const { id } = await params;
    const voice = await db
      .prepare('SELECT id,voice_id,consent_evidence_key FROM voices WHERE id=? AND owner=?')
      .bind(id, owner)
      .first<{ id: string; voice_id: string | null; consent_evidence_key: string | null }>();
    if (!voice) throw new AppError('Voice not found.', 404);
    await enforceUploadLimit(request, db, owner);

    const data = await request.formData();
    const audio = data.get('audio');
    if (data.get('consent') !== 'yes') {
      throw new AppError('Confirm your permission to use this recording.');
    }
    if (!isValidAudioFile(audio)) {
      throw new AppError('Choose an MP3, WAV, M4A, AAC, OGG or WebM recording under 15 MB.');
    }
    const audioBytes = await audio.arrayBuffer();
    const mime = validatedAudioMime(audio, audioBytes);

    const recordingId = crypto.randomUUID();
    const objectKey = `${owner}/${recordingId}`;
    const now = new Date().toISOString();
    await bucket.put(objectKey, audioBytes, {
      httpMetadata: { contentType: mime },
    });

    try {
      const variants = await db
        .prepare('SELECT provider_voice_id FROM voice_variants WHERE voice_id=? AND owner=?')
        .bind(id, owner)
        .all<{ provider_voice_id: string }>();
      if (voice.voice_id || variants.results.length) {
        const provider = getVoiceProvider();
        for (const variant of variants.results) {
          await provider.deleteVoice(variant.provider_voice_id);
        }
        if (voice.voice_id) await provider.deleteVoice(voice.voice_id);
      }
      await db.batch([
        // A new sample was never checked against the consent phrase: back to attested (ADR 0003).
        db
          .prepare(`UPDATE voices SET voice_id=NULL,clone_recording_id=NULL,${DOWNGRADE_CONSENT_SQL} WHERE id=? AND owner=?`)
          .bind(id, owner),
        db.prepare('DELETE FROM voice_variants WHERE voice_id=? AND owner=?').bind(id, owner),
        db.prepare('INSERT INTO recordings(id,owner,voice_id,name,kind,object_key,mime,transcript,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
          .bind(recordingId, owner, id, audio.name.slice(0, 150), 'original', objectKey, mime, '', now),
      ]);
    } catch (error) {
      await bucket.delete(objectKey);
      throw error;
    }

    if (voice.consent_evidence_key) await bucket.delete(voice.consent_evidence_key).catch(() => {});
    return Response.json({ id: recordingId }, { status: 201 });
  } catch (error) {
    return failure(error);
  }
}
