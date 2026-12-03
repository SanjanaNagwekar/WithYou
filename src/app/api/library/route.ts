import { AppError, context, failure } from '@/lib/server';
import { isVoiceProviderConfigured, voiceProviderMode } from '@/lib/providers';
import { isTranslationProviderConfigured } from '@/lib/providers/translation';
import { isAudioMlConfigured } from '@/lib/providers/audio-ml';
import { assertRequestSize, isValidAudioFile, validatedAudioMime } from '@/lib/validation';
import { enforceUploadLimit } from '@/lib/request-limits';

export async function GET(request: Request) {
  try {
    const { db, owner } = await context(request);
    const [voices, recordings] = await Promise.all([
      db.prepare('SELECT id,name,relationship,voice_id,localization_gender,consent_tier,consent_verified_at FROM voices WHERE owner=? ORDER BY created_at DESC').bind(owner).all(),
      db.prepare('SELECT id,name,kind,transcript,source_transcript,source_language,target_language,translation_edited,voice_id,mood,pace,volume,updated_at,created_at,(watermark_payload IS NOT NULL) AS watermarked FROM recordings WHERE owner=? ORDER BY created_at DESC').bind(owner).all(),
    ]);
    return Response.json(
      {
        voices: voices.results,
        recordings: recordings.results,
        configured: isVoiceProviderConfigured(),
        translationConfigured: isTranslationProviderConfigured(),
        providerMode: voiceProviderMode(),
        consentVerificationConfigured: isAudioMlConfigured(),
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request) {
  try {
    const { db, owner, bucket } = await context(request, true);
    assertRequestSize(request.headers.get('content-length'), 'Please choose a recording under 15 MB.');
    await enforceUploadLimit(request, db, owner);
    const data = await request.formData();
    const name = String(data.get('name') || '').trim();
    const relationship = String(data.get('relationship') || '').trim();
    const audio = data.get('audio');
    if (!name || name.length > 80 || relationship.length > 80 || data.get('consent') !== 'yes') {
      throw new AppError('Add a name and confirm your permission to preserve this voice.');
    }
    if (!isValidAudioFile(audio)) {
      throw new AppError('Choose an MP3, WAV, M4A, AAC, OGG or WebM recording under 15 MB.');
    }

    const voiceId = crypto.randomUUID();
    const recordingId = crypto.randomUUID();
    const objectKey = `${owner}/${recordingId}`;
    const now = new Date().toISOString();
    const audioBytes = await audio.arrayBuffer();
    const mime = validatedAudioMime(audio, audioBytes);
    await bucket.put(objectKey, audioBytes, { httpMetadata: { contentType: mime } });
    try {
      await db.batch([
        db.prepare('INSERT INTO voices(id,owner,name,relationship,consent_at,created_at) VALUES(?,?,?,?,?,?)').bind(voiceId, owner, name, relationship, now, now),
        db.prepare('INSERT INTO recordings(id,owner,voice_id,name,kind,object_key,mime,transcript,created_at) VALUES(?,?,?,?,?,?,?,?,?)').bind(recordingId, owner, voiceId, audio.name.slice(0, 150), 'original', objectKey, mime, '', now),
      ]);
    } catch (error) {
      await bucket.delete(objectKey);
      throw error;
    }
    return Response.json({ id: voiceId }, { status: 201 });
  } catch (error) {
    return failure(error);
  }
}
