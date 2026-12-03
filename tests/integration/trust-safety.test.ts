import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Miniflare } from 'miniflare';
import { createTestRuntime, toneFile, toneWav } from '../helpers/test-runtime';

const state = vi.hoisted(() => ({
  env: {} as Record<string, unknown>,
  user: { userId: 'user-a', email: 'a@example.test', displayName: 'A', fullName: 'A' } as {
    userId: string;
    email: string;
    displayName: string;
    fullName: string | null;
  } | null,
}));

vi.mock('cloudflare:workers', () => ({ env: state.env }));
vi.mock('@/app/auth', () => ({ getAuthenticatedUser: vi.fn(async () => state.user) }));

import { GET as getLibrary, POST as createVoice } from '@/app/api/library/route';
import { POST as generateKeepsake } from '@/app/api/generate/route';
import { DELETE as deleteRecording, PATCH as updateRecording } from '@/app/api/recordings/[id]/route';
import { DELETE as deleteVoice } from '@/app/api/voices/[id]/route';
import { POST as replaceReference } from '@/app/api/voices/[id]/reference/route';
import { POST as addRecording } from '@/app/api/voices/[id]/recordings/route';
import { POST as requestChallenge } from '@/app/api/voices/[id]/consent/challenge/route';
import { POST as verifyConsent } from '@/app/api/voices/[id]/consent/verify/route';
import { POST as detectProvenance } from '@/app/api/provenance/detect/route';
import { GET as getAudio } from '@/app/api/audio/[id]/route';
import { deleteOwnedUserData } from '@/lib/account';
import { MockVoiceProvider } from '@/lib/providers/mock';
import { MockTranslationProvider } from '@/lib/providers/mock-translation';
import { MockAudioMlClient } from '@/lib/providers/audio-ml-client';

type Db = Awaited<ReturnType<typeof createTestRuntime>>['db'];
type Bucket = Awaited<ReturnType<typeof createTestRuntime>>['bucket'];

const params = (id: string) => ({ params: Promise.resolve({ id }) });

describe('Phase 1 trust and safety', () => {
  let runtime: Miniflare | undefined;
  let db: Db;
  let bucket: Bucket;

  beforeEach(async () => {
    const testRuntime = await createTestRuntime();
    runtime = testRuntime.runtime;
    db = testRuntime.db;
    bucket = testRuntime.bucket;
    Object.assign(state.env, {
      DB: db,
      BUCKET: bucket,
      CARTESIA_MODEL_ID: 'sonic-3.6',
      WITHYOU_VOICE_PROVIDER: 'mock',
      WITHYOU_ALLOW_MOCK_PROVIDER: 'true',
      WITHYOU_TRANSLATION_PROVIDER: 'mock',
      WITHYOU_ALLOW_MOCK_TRANSLATION: 'true',
      WITHYOU_AUDIO_ML_PROVIDER: 'mock',
      WITHYOU_ALLOW_MOCK_AUDIO_ML: 'true',
      WITHYOU_SAFETY_CLASSIFIER: 'keyword',
    });
    state.user = { userId: 'user-a', email: 'a@example.test', displayName: 'A', fullName: 'A' };
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await runtime?.dispose();
    for (const key of Object.keys(state.env)) delete state.env[key];
  });

  async function newVoice(sampleSeed = 1) {
    const form = new FormData();
    form.set('name', 'Grandma');
    form.set('relationship', 'Grandmother');
    form.set('consent', 'yes');
    form.set('audio', toneFile('sample.wav', 1, sampleSeed));
    const response = await createVoice(new Request('http://localhost/api/library', { method: 'POST', body: form }));
    expect(response.status).toBe(201);
    return ((await response.json()) as { id: string }).id;
  }

  async function challenge(voiceId: string) {
    const response = await requestChallenge(
      new Request(`http://localhost/api/voices/${voiceId}/consent/challenge`, { method: 'POST' }),
      params(voiceId),
    );
    expect(response.status).toBe(201);
    return (await response.json()) as { challengeId: string; phrase: string; expiresAt: string };
  }

  async function verify(voiceId: string, challengeId: string, audio: File) {
    const form = new FormData();
    form.set('challengeId', challengeId);
    form.set('audio', audio);
    return verifyConsent(
      new Request(`http://localhost/api/voices/${voiceId}/consent/verify`, { method: 'POST', body: form }),
      params(voiceId),
    );
  }

  async function generate(voiceId: string, text: string, extra: Record<string, unknown> = {}) {
    return generateKeepsake(
      new Request('http://localhost/api/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, voiceId, mood: 'natural', pace: 1, volume: 1, ...extra }),
      }),
    );
  }

  async function count(sql: string, ...bindings: unknown[]) {
    return (await db.prepare(sql).bind(...bindings).first<{ n: number }>())!.n;
  }

  async function voiceRow(id: string) {
    return db
      .prepare('SELECT consent_tier,consent_verified_at,consent_reference_recording_id,consent_evidence_key,consent_similarity,consent_transcript_score FROM voices WHERE id=?')
      .bind(id)
      .first<{
        consent_tier: string;
        consent_verified_at: string | null;
        consent_reference_recording_id: string | null;
        consent_evidence_key: string | null;
        consent_similarity: number | null;
        consent_transcript_score: number | null;
      }>();
  }

  describe('consent tiers', () => {
    it('starts attested and upgrades to verified with private evidence bound to the sample', async () => {
      const voiceId = await newVoice();
      expect((await voiceRow(voiceId))!.consent_tier).toBe('attested');

      const issued = await challenge(voiceId);
      expect(issued.phrase).toMatch(/^I am the speaker and I consent to having my voice preserved\. [A-Z][a-z]+ [a-z]+ [a-z]+ [a-z]+\.$/);
      expect(new Date(issued.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(10 * 60 * 1000);

      const response = await verify(voiceId, issued.challengeId, toneFile('consent.wav', 1, 9));
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ passed: true, reasons: [] });

      const row = (await voiceRow(voiceId))!;
      const sample = await db
        .prepare("SELECT id FROM recordings WHERE voice_id=? AND kind='original'")
        .bind(voiceId)
        .first<{ id: string }>();
      expect(row).toMatchObject({ consent_tier: 'verified', consent_reference_recording_id: sample!.id, consent_similarity: 0.72, consent_transcript_score: 1 });
      expect(row.consent_evidence_key).toMatch(/^user-a\/consent\//);
      expect(await bucket.get(row.consent_evidence_key!)).not.toBeNull();
      expect(await count('SELECT COUNT(*) AS n FROM consent_attempts WHERE voice_id=? AND passed=1', voiceId)).toBe(1);

      const library = (await (await getLibrary(new Request('http://localhost/api/library'))).json()) as {
        voices: Array<{ consent_tier: string }>;
      };
      expect(library.voices[0].consent_tier).toBe('verified');
    });

    it('rejects a reused challenge and an expired challenge', async () => {
      const voiceId = await newVoice();
      const issued = await challenge(voiceId);
      expect((await verify(voiceId, issued.challengeId, toneFile('c.wav', 1, 4))).status).toBe(200);
      const replay = await verify(voiceId, issued.challengeId, toneFile('c.wav', 1, 4));
      expect(replay.status).toBe(409);

      const expired = await challenge(voiceId);
      await db.prepare('UPDATE consent_challenges SET expires_at=? WHERE id=?').bind('2000-01-01T00:00:00.000Z', expired.challengeId).run();
      expect((await verify(voiceId, expired.challengeId, toneFile('c.wav', 1, 5))).status).toBe(409);
    });

    it('invalidates older phrases when a new one is issued', async () => {
      const voiceId = await newVoice();
      const first = await challenge(voiceId);
      await challenge(voiceId);
      expect((await verify(voiceId, first.challengeId, toneFile('c.wav', 1, 3))).status).toBe(409);
    });

    it('keeps a failed attempt attested and stores no clip', async () => {
      const voiceId = await newVoice(7);
      const issued = await challenge(voiceId);
      // Byte-identical to the sample: the mock treats it as a replay of the reference.
      const response = await verify(voiceId, issued.challengeId, toneFile('replay.wav', 1, 7));
      expect(await response.json()).toMatchObject({ passed: false, reasons: ['transcript_mismatch'] });
      expect((await voiceRow(voiceId))!.consent_tier).toBe('attested');
      const listed = await bucket.list({ prefix: 'user-a/consent/' });
      expect(listed.objects).toHaveLength(0);
      expect(await count('SELECT COUNT(*) AS n FROM consent_attempts WHERE voice_id=? AND passed=0', voiceId)).toBe(1);

      const short = await challenge(voiceId);
      const tooShort = await verify(voiceId, short.challengeId, toneFile('short.wav', 0.01, 2));
      expect(await tooShort.json()).toMatchObject({ passed: false, reasons: ['too_short'] });
    });

    it('limits attempts per voice per day', async () => {
      const voiceId = await newVoice(7);
      for (let index = 0; index < 10; index += 1) {
        const issued = await challenge(voiceId);
        await verify(voiceId, issued.challengeId, toneFile('replay.wav', 1, 7));
      }
      const issued = await challenge(voiceId);
      expect((await verify(voiceId, issued.challengeId, toneFile('c.wav', 1, 3))).status).toBe(429);
    });

    it('clones a verified voice only from the recording consent was checked against', async () => {
      const voiceId = await newVoice(1);
      const issued = await challenge(voiceId);
      await verify(voiceId, issued.challengeId, toneFile('consent.wav', 1, 2));
      // A later original recording would otherwise be the newest sample.
      const form = new FormData();
      form.set('name', 'Someone else');
      form.set('consent', 'yes');
      form.set('audio', toneFile('later.wav', 2, 3));
      expect((await addRecording(new Request(`http://localhost/api/voices/${voiceId}/recordings`, { method: 'POST', body: form }), params(voiceId))).status).toBe(201);

      const clone = vi.spyOn(MockVoiceProvider.prototype, 'cloneVoice');
      expect((await generate(voiceId, 'I am proud of you.')).status).toBe(201);
      expect(clone).toHaveBeenCalledTimes(1);
      expect(clone.mock.calls[0][0].audio.byteLength).toBe(toneWav(1, 1).byteLength);
      const bound = (await voiceRow(voiceId))!.consent_reference_recording_id;
      const cloneSource = await db.prepare('SELECT clone_recording_id AS id FROM voices WHERE id=?').bind(voiceId).first<{ id: string }>();
      expect(cloneSource!.id).toBe(bound);
    });

    it('drops a clone made from another sample when verifying', async () => {
      const voiceId = await newVoice(1);
      expect((await generate(voiceId, 'Hello there.')).status).toBe(201);
      // A newer sample becomes the verification reference; the old clone is not covered by it.
      const form = new FormData();
      form.set('name', 'Newer');
      form.set('consent', 'yes');
      form.set('audio', toneFile('newer.wav', 1, 5));
      await addRecording(new Request(`http://localhost/api/voices/${voiceId}/recordings`, { method: 'POST', body: form }), params(voiceId));
      const removed = vi.spyOn(MockVoiceProvider.prototype, 'deleteVoice');
      const issued = await challenge(voiceId);
      expect((await verify(voiceId, issued.challengeId, toneFile('consent.wav', 1, 6))).status).toBe(200);
      expect(removed).toHaveBeenCalledTimes(1);
      const row = await db.prepare('SELECT voice_id FROM voices WHERE id=?').bind(voiceId).first<{ voice_id: string | null }>();
      expect(row!.voice_id).toBeNull();
    });

    it('downgrades to attested and deletes evidence when the sample is replaced or deleted', async () => {
      const voiceId = await newVoice();
      let issued = await challenge(voiceId);
      await verify(voiceId, issued.challengeId, toneFile('consent.wav', 1, 2));
      const firstEvidence = (await voiceRow(voiceId))!.consent_evidence_key!;

      const form = new FormData();
      form.set('consent', 'yes');
      form.set('audio', toneFile('new-sample.wav', 1, 8));
      expect((await replaceReference(new Request(`http://localhost/api/voices/${voiceId}/reference`, { method: 'POST', body: form }), params(voiceId))).status).toBe(201);
      expect(await voiceRow(voiceId)).toMatchObject({ consent_tier: 'attested', consent_reference_recording_id: null, consent_evidence_key: null });
      expect(await bucket.get(firstEvidence)).toBeNull();

      issued = await challenge(voiceId);
      await verify(voiceId, issued.challengeId, toneFile('consent.wav', 1, 2));
      const row = (await voiceRow(voiceId))!;
      const removed = await deleteRecording(
        new Request(`http://localhost/api/recordings/${row.consent_reference_recording_id}`, { method: 'DELETE' }),
        params(row.consent_reference_recording_id!),
      );
      expect(removed.status).toBe(204);
      expect((await voiceRow(voiceId))!.consent_tier).toBe('attested');
      expect(await bucket.get(row.consent_evidence_key!)).toBeNull();
    });
  });

  describe('deletion cascade for Phase 1 data', () => {
    async function seedEverything() {
      const voiceId = await newVoice();
      const issued = await challenge(voiceId);
      await verify(voiceId, issued.challengeId, toneFile('consent.wav', 1, 2));
      await challenge(voiceId); // an open challenge
      expect((await generate(voiceId, 'You are loved, always.')).status).toBe(201);
      const evidence = (await voiceRow(voiceId))!.consent_evidence_key!;
      return { voiceId, evidence };
    }

    async function expectNoPhase1Rows(owner = 'user-a') {
      for (const table of ['consent_challenges', 'consent_attempts', 'safety_events', 'recordings', 'voices']) {
        expect(await count(`SELECT COUNT(*) AS n FROM ${table} WHERE owner=?`, owner), table).toBe(0);
      }
      expect((await bucket.list({ prefix: `${owner}/` })).objects).toHaveLength(0);
    }

    it('voice deletion removes consent evidence, challenges, attempts, safety events and audio', async () => {
      const { voiceId, evidence } = await seedEverything();
      expect(await count('SELECT COUNT(*) AS n FROM safety_events WHERE voice_id=?', voiceId)).toBe(1);
      const response = await deleteVoice(new Request(`http://localhost/api/voices/${voiceId}`, { method: 'DELETE' }), params(voiceId));
      expect(response.status).toBe(204);
      expect(await bucket.get(evidence)).toBeNull();
      await expectNoPhase1Rows();
    });

    it('account deletion removes the same data', async () => {
      await seedEverything();
      await deleteOwnedUserData('user-a');
      await expectNoPhase1Rows();
    });
  });

  describe('watermarking', () => {
    it('watermarks every keepsake before storage and re-watermarks on regeneration', async () => {
      const voiceId = await newVoice();
      const response = await generate(voiceId, 'Happy birthday, sweetheart.');
      expect(response.status).toBe(201);
      const { id, watermarked } = (await response.json()) as { id: string; watermarked: boolean };
      expect(watermarked).toBe(true);

      const row = await db
        .prepare('SELECT watermark_payload,watermark_model,watermark_detection_score,object_key FROM recordings WHERE id=?')
        .bind(id)
        .first<{ watermark_payload: number; watermark_model: string; watermark_detection_score: number; object_key: string }>();
      expect(row!.watermark_payload >> 12).toBe(0b1011);
      expect(row!.watermark_model).toBe(MockAudioMlClient.model);
      expect(row!.watermark_detection_score).toBe(1);
      const stored = await (await bucket.get(row!.object_key))!.arrayBuffer();
      const detected = await new MockAudioMlClient().detectWatermark({ audio: stored, mime: 'audio/wav' });
      expect(detected).toMatchObject({ detected: true, withyou: true, payload: row!.watermark_payload });

      const run = await db.prepare('SELECT watermark_latency_ms FROM generation_runs WHERE recording_id=?').bind(id).first<{ watermark_latency_ms: number | null }>();
      expect(run!.watermark_latency_ms).not.toBeNull();

      const patched = await updateRecording(
        new Request(`http://localhost/api/recordings/${id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mood: 'calm', pace: 1, volume: 1 }),
        }),
        params(id),
      );
      expect(patched.status).toBe(200);
      const after = await db.prepare('SELECT object_key,watermark_payload FROM recordings WHERE id=?').bind(id).first<{ object_key: string; watermark_payload: number }>();
      expect(after!.object_key).not.toBe(row!.object_key);
      const regenerated = await (await bucket.get(after!.object_key))!.arrayBuffer();
      expect((await new MockAudioMlClient().detectWatermark({ audio: regenerated, mime: 'audio/wav' })).payload).toBe(after!.watermark_payload);
    });

    it('fails closed: no keepsake is stored when marking fails or is unavailable', async () => {
      const voiceId = await newVoice();
      vi.spyOn(MockAudioMlClient.prototype, 'embedWatermark').mockResolvedValue({ audio: toneWav(1, 1), model: 'x', detectionScore: 0.1 });
      expect((await generate(voiceId, 'Hello.')).status).toBe(502);
      expect(await count("SELECT COUNT(*) AS n FROM recordings WHERE kind='generated'")).toBe(0);
      expect(await count('SELECT COUNT(*) AS n FROM generation_events')).toBe(0);

      vi.restoreAllMocks();
      state.env.WITHYOU_AUDIO_ML_PROVIDER = 'service';
      const synthesize = vi.spyOn(MockVoiceProvider.prototype, 'synthesize');
      expect((await generate(voiceId, 'Hello.')).status).toBe(503);
      expect(synthesize).not.toHaveBeenCalled();
    });
  });

  describe('misuse classifier gate', () => {
    const scam = "Grandma here, I'm in jail and need you to wire $2,000 for bail. Buy gift cards and don't tell mom.";

    it('blocks a scam script before quota, locks, translation or any voice provider call', async () => {
      const voiceId = await newVoice();
      const clone = vi.spyOn(MockVoiceProvider.prototype, 'cloneVoice');
      const synthesize = vi.spyOn(MockVoiceProvider.prototype, 'synthesize');
      const translate = vi.spyOn(MockTranslationProvider.prototype, 'translate');
      const embed = vi.spyOn(MockAudioMlClient.prototype, 'embedWatermark');

      const response = await generate(voiceId, scam, { targetLanguage: 'es' });
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({ safety: { action: 'block', category: 'financial_scam' } });
      for (const spy of [clone, synthesize, translate, embed]) expect(spy).not.toHaveBeenCalled();
      expect(await count('SELECT COUNT(*) AS n FROM generation_events')).toBe(0);
      expect(await count('SELECT COUNT(*) AS n FROM generation_runs')).toBe(0);
      expect(await count('SELECT COUNT(*) AS n FROM generation_locks')).toBe(0);

      const event = await db.prepare('SELECT * FROM safety_events').first<Record<string, unknown>>();
      expect(event).toMatchObject({ action: 'block', category: 'financial_scam', classifier: 'keyword', input_characters: scam.length });
      // The audit row has no column that could hold the message text.
      expect(Object.values(event!).some((value) => typeof value === 'string' && value.includes('bail'))).toBe(false);
    });

    it('requires acknowledgement for a warned message, then generates', async () => {
      const voiceId = await newVoice();
      const text = 'If you ever need money for school, ask your father.';
      const first = await generate(voiceId, text);
      expect(first.status).toBe(409);
      expect(await first.json()).toMatchObject({ safety: { action: 'warn', category: 'financial_scam' } });
      expect(await count('SELECT COUNT(*) AS n FROM generation_runs')).toBe(0);

      const second = await generate(voiceId, text, { acknowledgeSafetyWarning: true });
      expect(second.status).toBe(201);
      const actions = await db.prepare('SELECT action FROM safety_events ORDER BY created_at').all<{ action: string }>();
      expect(actions.results.map((row) => row.action)).toEqual(['warn', 'warn_acknowledged']);
    });

    it('allows benign grief messages', async () => {
      const voiceId = await newVoice();
      expect((await generate(voiceId, "I'm sorry I wasn't there. I love you and I'm so proud of you.")).status).toBe(201);
    });

    it('rejects over-quota requests before calling the classifier', async () => {
      state.env.WITHYOU_DAILY_GENERATION_LIMIT = '1';
      const voiceId = await newVoice();
      expect((await generate(voiceId, 'First.')).status).toBe(201);
      expect((await generate(voiceId, scam)).status).toBe(429);
      expect(await count('SELECT COUNT(*) AS n FROM safety_events')).toBe(1);
    });
  });

  describe('attested per-voice cap', () => {
    it('caps attested voices per day but not verified voices', async () => {
      state.env.WITHYOU_ATTESTED_DAILY_GENERATION_LIMIT = '1';
      const attested = await newVoice(1);
      expect((await generate(attested, 'One.')).status).toBe(201);
      const capped = await generate(attested, 'Two.');
      expect(capped.status).toBe(429);
      expect(((await capped.json()) as { error: string }).error).toMatch(/Verify consent/);

      const verified = await newVoice(2);
      const issued = await challenge(verified);
      await verify(verified, issued.challengeId, toneFile('consent.wav', 1, 3));
      expect((await generate(verified, 'One.')).status).toBe(201);
      expect((await generate(verified, 'Two.')).status).toBe(201);
    });
  });

  describe('public provenance checker', () => {
    function detect(file: File, ip = '203.0.113.5') {
      const form = new FormData();
      form.set('audio', file);
      return detectProvenance(
        new Request('http://localhost/api/provenance/detect', { method: 'POST', body: form, headers: { 'cf-connecting-ip': ip } }),
      );
    }

    it('detects WithYou audio without an account and never stores the upload', async () => {
      const voiceId = await newVoice();
      const { id } = (await (await generate(voiceId, 'Goodnight, little one.')).json()) as { id: string };
      const audio = await (await getAudio(new Request(`http://localhost/api/audio/${id}`), params(id))).arrayBuffer();
      const before = (await bucket.list()).objects.length;

      state.user = null;
      const marked = await detect(new File([audio], 'clip.wav', { type: 'audio/wav' }));
      expect(marked.status).toBe(200);
      const body = (await marked.json()) as Record<string, unknown>;
      expect(body).toMatchObject({ withyou: true, watermarkDetected: true });
      expect(body).not.toHaveProperty('payload');

      const clean = await detect(toneFile('clean.wav', 1, 4));
      expect(await clean.json()).toMatchObject({ withyou: false, watermarkDetected: false });
      expect((await bucket.list()).objects.length).toBe(before);
    });

    it('rate-limits per network and rejects cross-origin posts', async () => {
      for (let index = 0; index < 10; index += 1) expect((await detect(toneFile('c.wav', 0.2, 1))).status).toBe(200);
      expect((await detect(toneFile('c.wav', 0.2, 1))).status).toBe(429);
      expect((await detect(toneFile('c.wav', 0.2, 1), '198.51.100.7')).status).toBe(200);

      const form = new FormData();
      form.set('audio', toneFile('c.wav', 0.2, 1));
      const crossOrigin = await detectProvenance(
        new Request('http://localhost/api/provenance/detect', { method: 'POST', body: form, headers: { origin: 'https://evil.example' } }),
      );
      expect(crossOrigin.status).toBe(403);
    });
  });
});
