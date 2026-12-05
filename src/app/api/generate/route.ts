import { AppError, context, failure } from '@/lib/server';
import {
  getVoiceProvider,
  isVoiceProviderConfigured,
  voiceProviderDescriptor,
} from '@/lib/providers';
import { getTranslationProvider } from '@/lib/providers/translation';
import { GenerationRunTracker } from '@/lib/generation-runs';
import { parseKeepsakeRequest } from '@/lib/validation';
import { keepsakeLocalizationAccent } from '@/lib/languages';
import {
  acquireGenerationLock,
  enforceAttestedVoiceLimit,
  enforceGenerationLimit,
  safetyEventStatement,
  synthesizeKeepsake,
} from '@/lib/voice-generation';
import { isAudioMlConfigured } from '@/lib/providers/audio-ml';
import { watermarkKeepsake } from '@/lib/provenance';
import { screenMessage } from '@/lib/safety/screen';

export async function POST(request: Request) {
  let release: (() => Promise<unknown>) | undefined;
  let run: GenerationRunTracker | undefined;

  try {
    const { db, owner, bucket } = await context(request, true);
    if (!isVoiceProviderConfigured()) {
      throw new AppError('Voice generation is not available yet.', 503);
    }
    // Every keepsake must be watermarked, so fail before any paid call if marking is unavailable.
    if (!isAudioMlConfigured()) {
      throw new AppError('Voice generation is paused until synthetic-audio marking is available.', 503);
    }

    const body = (await request.json()) as {
      text?: unknown;
      voiceId?: unknown;
      targetLanguage?: unknown;
      mood?: unknown;
      pace?: unknown;
      volume?: unknown;
      acknowledgeSafetyWarning?: unknown;
    };
    const {
      sourceText,
      voiceId,
      targetLanguage,
      delivery,
    } = parseKeepsakeRequest(body);

    const voice = await db
      .prepare(
        'SELECT id,name,voice_id,consent_tier,consent_reference_recording_id FROM voices WHERE id=? AND owner=?',
      )
      .bind(voiceId, owner)
      .first<{
        id: string;
        name: string;
        voice_id: string | null;
        consent_tier: string;
        consent_reference_recording_id: string | null;
      }>();
    if (!voice) throw new AppError('Voice not found.', 404);

    // Reject over-quota requests before the classifier or any paid voice provider is called.
    await enforceGenerationLimit(db, owner);
    await enforceAttestedVoiceLimit(db, owner, voice);

    // Misuse gate: runs before the lock, translation, cloning and synthesis, and before any
    // quota is consumed (quota is counted from successful generation_events only).
    const screening = await screenMessage(sourceText);
    const acknowledged = body.acknowledgeSafetyWarning === true;
    const recordedAction =
      screening.action === 'warn' && acknowledged ? 'warn_acknowledged' : screening.action;
    await safetyEventStatement(db, {
      owner,
      voiceId: voice.id,
      action: recordedAction,
      category: screening.category,
      confidence: screening.confidence,
      rationaleCode: screening.rationale_code,
      classifier: screening.classifier,
      model: screening.model,
      latencyMs: screening.latencyMs,
      inputCharacters: sourceText.length,
    }).run();
    if (screening.action === 'block') {
      return Response.json(
        {
          error:
            'WithYou can’t create this keepsake. Messages that ask a listener for money, codes or account details, claim official authority, or threaten someone are blocked to prevent voice-clone fraud.',
          safety: { action: 'block', category: screening.category },
        },
        { status: 422 },
      );
    }
    if (screening.action === 'warn' && !acknowledged) {
      return Response.json(
        {
          error:
            screening.category === 'self_harm'
              ? 'This message talks about self-harm. If you or someone you love is struggling, you can call or text 988 (US) or contact local emergency services. You can still create this keepsake if it is what you intend.'
              : 'This message may read like a request a scammer would make in a cloned voice. Please review it. You can still create it if it is what you intend.',
          safety: { action: 'warn', category: screening.category },
        },
        { status: 409 },
      );
    }
    await acquireGenerationLock(db, voice.id);
    release = () =>
      db.prepare('DELETE FROM generation_locks WHERE voice_id=?').bind(voice.id).run();

    const provider = getVoiceProvider();
    const providerDescriptor = voiceProviderDescriptor();
    run = await GenerationRunTracker.start(db, {
      owner,
      voiceId: voice.id,
      operation: 'create',
      ...providerDescriptor,
      targetLanguage,
      inputCharacters: sourceText.length,
    });

    const translation =
      targetLanguage === 'en'
        ? { translatedText: sourceText, provider: 'none' as const }
        : await run.measure('translation', () =>
            getTranslationProvider().translate({
              text: sourceText,
              sourceLanguage: 'en',
              targetLanguage,
            }),
          );
    const transcript = translation.translatedText;

    if (!voice.voice_id) {
      // A verified voice clones only from the recording its consent was checked against.
      const recording = voice.consent_reference_recording_id
        ? await db
            .prepare(
              "SELECT id,object_key,mime,name FROM recordings WHERE id=? AND voice_id=? AND owner=? AND kind='original'",
            )
            .bind(voice.consent_reference_recording_id, voice.id, owner)
            .first<{ id: string; object_key: string; mime: string; name: string }>()
        : await db
            .prepare(
              "SELECT id,object_key,mime,name FROM recordings WHERE voice_id=? AND owner=? AND kind='original' ORDER BY created_at DESC LIMIT 1",
            )
            .bind(voice.id, owner)
            .first<{ id: string; object_key: string; mime: string; name: string }>();
      if (!recording) throw new AppError('Please add an original recording first.');

      const source = await bucket.get(recording.object_key);
      if (!source) throw new AppError('Reference recording unavailable.');
      const referenceAudio = await source.arrayBuffer();
      run.setReferenceBytes(referenceAudio.byteLength);
      voice.voice_id = await run.measure('clone', () =>
        provider.cloneVoice({
          audio: referenceAudio,
          mime: recording.mime,
          fileName: recording.name,
          name: voice.name,
        }),
      );
      await db
        .prepare('UPDATE voices SET voice_id=?,clone_recording_id=? WHERE id=? AND owner=?')
        .bind(voice.voice_id, recording.id, voice.id, owner)
        .run();
    }

    let synthesisVoiceId = voice.voice_id;
    if (targetLanguage !== 'en') {
      const existingVariant = await db
        .prepare(
          'SELECT provider_voice_id FROM voice_variants WHERE voice_id=? AND owner=? AND language=?',
        )
        .bind(voice.id, owner, targetLanguage)
        .first<{ provider_voice_id: string }>();
      if (existingVariant) {
        synthesisVoiceId = existingVariant.provider_voice_id;
      } else {
        const localizedVoiceId = await run.measure('localization', () =>
          provider.localizeVoice({
            providerVoiceId: voice.voice_id!,
            language: targetLanguage,
            accent: keepsakeLocalizationAccent(targetLanguage),
            name: voice.name,
          }),
        );
        try {
          await db
            .prepare(
              'INSERT INTO voice_variants(id,owner,voice_id,language,provider_voice_id,created_at) VALUES(?,?,?,?,?,?)',
            )
            .bind(
              crypto.randomUUID(),
              owner,
              voice.id,
              targetLanguage,
              localizedVoiceId,
              new Date().toISOString(),
            )
            .run();
        } catch (error) {
          await provider.deleteVoice(localizedVoiceId).catch(() => {});
          throw error;
        }
        synthesisVoiceId = localizedVoiceId;
      }
    }

    const synthesized = await run.measure('synthesis', () =>
      synthesizeKeepsake(transcript, synthesisVoiceId, delivery, targetLanguage),
    );
    const watermark = await run.measure('watermark', () => watermarkKeepsake(synthesized));
    const audioBytes = watermark.audio;
    const id = crypto.randomUUID();
    const key = `${owner}/${id}`;
    const now = new Date().toISOString();
    await bucket.put(key, audioBytes, { httpMetadata: { contentType: 'audio/wav' } });

    try {
      await db.batch([
        db
          .prepare(
            'INSERT INTO recordings(id,owner,voice_id,name,kind,object_key,mime,transcript,source_transcript,source_language,target_language,translation_provider,translation_edited,mood,pace,volume,watermark_payload,watermark_model,watermark_detection_score,updated_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
          )
          .bind(
            id,
            owner,
            voice.id,
            transcript.slice(0, 45),
            'generated',
            key,
            'audio/wav',
            transcript,
            sourceText,
            'en',
            targetLanguage,
            translation.provider,
            0,
            delivery.mood,
            delivery.pace,
            delivery.volume,
            watermark.payload,
            watermark.model,
            watermark.detectionScore,
            now,
            now,
          ),
        db
          .prepare(
            'INSERT INTO generation_events(id,owner,voice_id,recording_id,action,created_at) VALUES(?,?,?,?,?,?)',
          )
          .bind(crypto.randomUUID(), owner, voice.id, id, 'create', now),
        run.successStatement({
          recordingId: id,
          outputBytes: audioBytes.byteLength,
          translationProvider: translation.provider,
        }),
      ]);
    } catch (error) {
      await bucket.delete(key);
      throw error;
    }

    return Response.json(
      { id, targetLanguage, watermarked: true, ...(screening.action === 'warn' ? { safety: { action: 'warn', category: screening.category } } : {}) },
      { status: 201 },
    );
  } catch (error) {
    if (run) await run.fail(error).catch(() => {});
    return failure(error);
  } finally {
    if (release) await release().catch(() => {});
  }
}
