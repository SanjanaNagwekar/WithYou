import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MockAudioMlClient, ServiceAudioMlClient } from '@/lib/providers/audio-ml-client';
import { clearGoogleTokenCache } from '@/lib/providers/google-auth';
import { AppError } from '@/lib/errors';

async function serviceAccount() {
  const keyPair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  );
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', keyPair.privateKey));
  let binary = '';
  for (const byte of der) binary += String.fromCharCode(byte);
  return JSON.stringify({
    project_id: 'withyou-test',
    client_email: 'invoker@withyou-test.iam.gserviceaccount.com',
    private_key: `-----BEGIN PRIVATE KEY-----\n${btoa(binary)}\n-----END PRIVATE KEY-----\n`,
  });
}

function wav(bytes = 2048) {
  const buffer = new ArrayBuffer(44 + bytes);
  const view = new DataView(buffer);
  [0x52, 0x49, 0x46, 0x46].forEach((value, index) => view.setUint8(index, value));
  view.setUint32(4, 36 + bytes, true);
  [0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20].forEach((value, index) => view.setUint8(8 + index, value));
  view.setUint32(16, 16, true);
  [0x64, 0x61, 0x74, 0x61].forEach((value, index) => view.setUint8(36 + index, value));
  view.setUint32(40, bytes, true);
  return buffer;
}

const consentBody = {
  passed: true,
  transcript_score: 0.93,
  speaker_similarity: 0.61,
  reasons: [],
  thresholds: { transcript: 0.8, speaker: 0.3 },
  models: { asr: 'faster-whisper/small-int8', speaker: 'ecapa' },
};

describe('ServiceAudioMlClient', () => {
  beforeEach(() => clearGoogleTokenCache());

  it('mints a Cloud Run ID token for the service audience and reuses it', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ id_token: 'google-id-token' }))
      .mockImplementation(async () => Response.json(consentBody));
    const client = new ServiceAudioMlClient('https://audio-ml-abc.a.run.app/', await serviceAccount(), fetchMock as typeof fetch);
    const input = { consent: { audio: wav(), mime: 'audio/wav' }, reference: { audio: wav(), mime: 'audio/wav' }, expectedPhrase: 'phrase words here', language: 'en' };

    await expect(client.verifyConsent(input)).resolves.toEqual({
      passed: true,
      transcriptScore: 0.93,
      speakerSimilarity: 0.61,
      reasons: [],
      models: { asr: 'faster-whisper/small-int8', speaker: 'ecapa' },
    });
    await client.verifyConsent(input);

    expect(fetchMock.mock.calls[0][0]).toBe('https://oauth2.googleapis.com/token');
    const assertion = new URLSearchParams(String(fetchMock.mock.calls[0][1].body)).get('assertion')!;
    const claims = JSON.parse(atob(assertion.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    expect(claims).toMatchObject({ target_audience: 'https://audio-ml-abc.a.run.app', iss: 'invoker@withyou-test.iam.gserviceaccount.com' });
    expect(claims).not.toHaveProperty('scope');
    expect(fetchMock.mock.calls[1][0]).toBe('https://audio-ml-abc.a.run.app/v1/consent/verify');
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe('Bearer google-id-token');
    expect(fetchMock).toHaveBeenCalledTimes(3); // token minted once
  });

  it('skips ID tokens for a local service', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json(consentBody));
    const client = new ServiceAudioMlClient('http://127.0.0.1:8080', undefined, fetchMock as typeof fetch);
    await client.verifyConsent({ consent: { audio: wav(), mime: 'audio/wav' }, reference: { audio: wav(), mime: 'audio/wav' }, expectedPhrase: 'p', language: 'en' });
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBeUndefined();
  });

  it('reads watermark metadata from embed headers', async () => {
    const marked = wav(4096);
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(marked, { headers: { 'x-watermark-model': 'audioseal-0.2.1/wm_16bits', 'x-watermark-detection-score': '0.998' } }),
    );
    const client = new ServiceAudioMlClient('http://localhost:8080', undefined, fetchMock as typeof fetch);
    const result = await client.embedWatermark({ audio: wav(), payload: 0xb123 });
    expect(result).toMatchObject({ model: 'audioseal-0.2.1/wm_16bits', detectionScore: 0.998 });
    expect(result.audio.byteLength).toBe(marked.byteLength);
    const form = fetchMock.mock.calls[0][1].body as FormData;
    expect(form.get('payload')).toBe(String(0xb123));
  });

  it('maps service failures to user-safe errors without raw details', async () => {
    const unreadable = new ServiceAudioMlClient('http://localhost:8080', undefined, vi.fn().mockResolvedValue(new Response('{"error":"undecodable_audio"}', { status: 422 })) as typeof fetch);
    await expect(unreadable.detectWatermark({ audio: wav(), mime: 'audio/wav' })).rejects.toMatchObject({ status: 400 });
    const down = new ServiceAudioMlClient('http://localhost:8080', undefined, vi.fn().mockRejectedValue(new Error('ECONNREFUSED 10.0.0.1')) as typeof fetch);
    const error = await down.detectWatermark({ audio: wav(), mime: 'audio/wav' }).catch((caught) => caught);
    expect(error).toBeInstanceOf(AppError);
    expect(error.status).toBe(503);
    expect(error.message).not.toContain('ECONNREFUSED');
  });

  it('refuses to call a remote service without credentials', async () => {
    const client = new ServiceAudioMlClient('https://audio-ml.example.run.app', undefined, vi.fn() as typeof fetch);
    await expect(client.detectWatermark({ audio: wav(), mime: 'audio/wav' })).rejects.toMatchObject({ status: 503 });
  });
});

describe('MockAudioMlClient', () => {
  const mock = new MockAudioMlClient();

  it('round-trips a payload through a private RIFF chunk', async () => {
    const marked = await mock.embedWatermark({ audio: wav(), payload: 0xb456 });
    expect(new DataView(marked.audio).getUint32(4, true)).toBe(marked.audio.byteLength - 8);
    await expect(mock.detectWatermark({ audio: marked.audio, mime: 'audio/wav' })).resolves.toMatchObject({ detected: true, withyou: true, payload: 0xb456 });
    await expect(mock.detectWatermark({ audio: wav(), mime: 'audio/wav' })).resolves.toMatchObject({ detected: false, payload: null });
    await expect(mock.detectWatermark({ audio: new ArrayBuffer(3), mime: 'audio/mpeg' })).resolves.toMatchObject({ detected: false });
  });

  it('simulates replay and short clips deterministically', async () => {
    const reference = wav();
    await expect(mock.verifyConsent({ consent: { audio: reference, mime: 'audio/wav' }, reference: { audio: reference, mime: 'audio/wav' } })).resolves.toMatchObject({ passed: false, reasons: ['transcript_mismatch'] });
    await expect(mock.verifyConsent({ consent: { audio: wav(10), mime: 'audio/wav' }, reference: { audio: reference, mime: 'audio/wav' } })).resolves.toMatchObject({ passed: false, reasons: ['too_short'] });
    await expect(mock.verifyConsent({ consent: { audio: wav(3000), mime: 'audio/wav' }, reference: { audio: reference, mime: 'audio/wav' } })).resolves.toMatchObject({ passed: true });
  });
});
