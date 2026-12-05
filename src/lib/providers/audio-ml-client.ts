import { AppError } from '@/lib/errors';
import { googleIdToken, parseServiceAccount } from '@/lib/providers/google-auth';

/** Worker-side contract for the audio-ml inference service (ADR 0002). */
export type ConsentReason = 'transcript_mismatch' | 'speaker_mismatch' | 'too_short' | 'no_speech';

export type ConsentVerification = {
  passed: boolean;
  transcriptScore: number;
  speakerSimilarity: number;
  reasons: ConsentReason[];
  models: { asr: string; speaker: string };
};

export type WatermarkedAudio = {
  audio: ArrayBuffer;
  model: string;
  detectionScore: number;
};

export type WatermarkDetection = {
  detected: boolean;
  withyou: boolean;
  probability: number;
  payload: number | null;
  model: string;
};

export type AudioClip = { audio: ArrayBuffer; mime: string };

export interface AudioMlClient {
  readonly mode: 'service' | 'mock';
  verifyConsent(input: {
    consent: AudioClip;
    reference: AudioClip;
    expectedPhrase: string;
    language: string;
  }): Promise<ConsentVerification>;
  embedWatermark(input: { audio: ArrayBuffer; payload: number }): Promise<WatermarkedAudio>;
  detectWatermark(input: AudioClip): Promise<WatermarkDetection>;
}

const CONSENT_REASONS = new Set<ConsentReason>(['transcript_mismatch', 'speaker_mismatch', 'too_short', 'no_speech']);

export class ServiceAudioMlClient implements AudioMlClient {
  readonly mode = 'service' as const;
  private readonly baseUrl: string;

  constructor(
    url: string,
    private readonly serviceAccountJson: string | undefined,
    private readonly fetchImplementation: typeof fetch = fetch,
  ) {
    this.baseUrl = url.replace(/\/+$/, '');
  }

  async verifyConsent(input: {
    consent: AudioClip;
    reference: AudioClip;
    expectedPhrase: string;
    language: string;
  }): Promise<ConsentVerification> {
    const form = new FormData();
    form.set('consent_audio', new File([input.consent.audio], 'consent', { type: input.consent.mime }));
    form.set('reference_audio', new File([input.reference.audio], 'reference', { type: input.reference.mime }));
    form.set('expected_phrase', input.expectedPhrase);
    form.set('language', input.language);
    const body = (await (await this.post('/v1/consent/verify', form, 90000)).json()) as {
      passed?: unknown;
      transcript_score?: unknown;
      speaker_similarity?: unknown;
      reasons?: unknown;
      models?: { asr?: unknown; speaker?: unknown };
    };
    if (
      typeof body.passed !== 'boolean' ||
      typeof body.transcript_score !== 'number' ||
      typeof body.speaker_similarity !== 'number' ||
      !Array.isArray(body.reasons)
    ) {
      throw invalidResponse();
    }
    return {
      passed: body.passed,
      transcriptScore: body.transcript_score,
      speakerSimilarity: body.speaker_similarity,
      reasons: body.reasons.filter((reason): reason is ConsentReason => CONSENT_REASONS.has(reason as ConsentReason)),
      models: { asr: String(body.models?.asr ?? 'unknown'), speaker: String(body.models?.speaker ?? 'unknown') },
    };
  }

  async embedWatermark(input: { audio: ArrayBuffer; payload: number }): Promise<WatermarkedAudio> {
    const form = new FormData();
    form.set('audio', new File([input.audio], 'keepsake.wav', { type: 'audio/wav' }));
    form.set('payload', String(input.payload));
    const response = await this.post('/v1/watermark/embed', form, 60000);
    const model = response.headers.get('x-watermark-model');
    const detectionScore = Number(response.headers.get('x-watermark-detection-score'));
    const audio = await response.arrayBuffer();
    if (!model || !Number.isFinite(detectionScore) || audio.byteLength < 44) throw invalidResponse();
    return { audio, model, detectionScore };
  }

  async detectWatermark(input: AudioClip): Promise<WatermarkDetection> {
    const form = new FormData();
    form.set('audio', new File([input.audio], 'clip', { type: input.mime }));
    const body = (await (await this.post('/v1/watermark/detect', form, 60000)).json()) as Record<string, unknown>;
    if (typeof body.detected !== 'boolean' || typeof body.probability !== 'number') throw invalidResponse();
    return {
      detected: body.detected,
      withyou: body.withyou === true,
      probability: body.probability,
      payload: typeof body.payload === 'number' ? body.payload : null,
      model: String(body.model ?? 'unknown'),
    };
  }

  private async post(path: string, form: FormData, timeoutMs: number): Promise<Response> {
    const headers: Record<string, string> = { 'x-request-id': crypto.randomUUID() };
    const token = await this.idToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    let response: Response;
    try {
      response = await this.fetchImplementation(`${this.baseUrl}${path}`, {
        method: 'POST',
        headers,
        body: form,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw unavailable();
    }
    if (response.status === 422) {
      throw new AppError('We could not read that audio. Please record or choose the clip again.', 400);
    }
    if (!response.ok) throw unavailable();
    return response;
  }

  private async idToken(): Promise<string | undefined> {
    // Local development talks to an unauthenticated service on localhost.
    if (/^http:\/\/(localhost|127\.0\.0\.1)/.test(this.baseUrl)) return undefined;
    if (!this.serviceAccountJson) throw unavailable();
    const credential = parseServiceAccount(this.serviceAccountJson, 'Audio check service');
    return googleIdToken(credential, this.baseUrl, this.fetchImplementation, () => unavailable());
  }
}

/**
 * Deterministic stand-in for CI, E2E and demos (opt-in only). It never inspects speech:
 * - consent fails `too_short` for clips under 1 KB and `transcript_mismatch` when the
 *   consent clip is byte-identical to the reference (a replay of the sample); otherwise passes;
 * - the "watermark" is a private RIFF chunk carrying the payload, so detection is exact
 *   for mock output and negative for everything else.
 */
export class MockAudioMlClient implements AudioMlClient {
  readonly mode = 'mock' as const;
  static readonly model = 'mock-watermark-v1';

  async verifyConsent(input: { consent: AudioClip; reference: AudioClip }): Promise<ConsentVerification> {
    const reasons: ConsentReason[] = [];
    if (input.consent.audio.byteLength < 1024) reasons.push('too_short');
    else if (equalBytes(input.consent.audio, input.reference.audio)) reasons.push('transcript_mismatch');
    return {
      passed: reasons.length === 0,
      transcriptScore: reasons.includes('transcript_mismatch') ? 0.2 : 1,
      speakerSimilarity: 0.72,
      reasons,
      models: { asr: 'mock-asr', speaker: 'mock-speaker' },
    };
  }

  async embedWatermark(input: { audio: ArrayBuffer; payload: number }): Promise<WatermarkedAudio> {
    return { audio: appendRiffChunk(input.audio, MOCK_CHUNK, input.payload), model: MockAudioMlClient.model, detectionScore: 1 };
  }

  async detectWatermark(input: AudioClip): Promise<WatermarkDetection> {
    const payload = readRiffChunk(input.audio, MOCK_CHUNK);
    return {
      detected: payload !== null,
      withyou: payload !== null && payload >> 12 === 0b1011,
      probability: payload !== null ? 1 : 0,
      payload,
      model: MockAudioMlClient.model,
    };
  }
}

const MOCK_CHUNK = 'wymk';

function appendRiffChunk(audio: ArrayBuffer, id: string, payload: number): ArrayBuffer {
  const source = new Uint8Array(audio);
  const output = new Uint8Array(source.byteLength + 12);
  output.set(source);
  const view = new DataView(output.buffer);
  for (let index = 0; index < 4; index += 1) view.setUint8(source.byteLength + index, id.charCodeAt(index));
  view.setUint32(source.byteLength + 4, 4, true);
  view.setUint32(source.byteLength + 8, payload, true);
  if (isRiff(view)) view.setUint32(4, output.byteLength - 8, true);
  return output.buffer;
}

function readRiffChunk(audio: ArrayBuffer, id: string): number | null {
  const view = new DataView(audio);
  if (audio.byteLength < 12 || !isRiff(view)) return null;
  let offset = 12;
  while (offset + 8 <= audio.byteLength) {
    const chunk = String.fromCharCode(...new Uint8Array(audio, offset, 4));
    const size = view.getUint32(offset + 4, true);
    if (chunk === id && size === 4 && offset + 12 <= audio.byteLength) return view.getUint32(offset + 8, true);
    offset += 8 + size + (size % 2);
  }
  return null;
}

function isRiff(view: DataView) {
  return view.byteLength >= 12 && view.getUint32(0, false) === 0x52494646 && view.getUint32(8, false) === 0x57415645;
}

function equalBytes(first: ArrayBuffer, second: ArrayBuffer) {
  if (first.byteLength !== second.byteLength) return false;
  const a = new Uint8Array(first);
  const b = new Uint8Array(second);
  return a.every((value, index) => value === b[index]);
}

function unavailable() {
  return new AppError('Voice safety checks are temporarily unavailable. Please try again shortly.', 503);
}

function invalidResponse() {
  return new AppError('Voice safety checks returned an unexpected response. Please try again.', 502);
}
