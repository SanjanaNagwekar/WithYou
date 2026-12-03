import { env } from 'cloudflare:workers';
import { AppError } from '@/lib/errors';
import { failure } from '@/lib/server';
import { getAudioMlClient, isAudioMlConfigured } from '@/lib/providers/audio-ml';
import { enforceProvenanceLimit } from '@/lib/request-limits';
import { assertRequestSize, isValidAudioFile, validatedAudioMime } from '@/lib/validation';

/**
 * Public provenance check (ADR 0004): does this clip carry a WithYou watermark?
 * No account needed. The upload is analysed in memory and never stored or logged, and the
 * response never reveals which keepsake or account the mark belongs to.
 */
export async function POST(request: Request) {
  try {
    const origin = request.headers.get('origin');
    if (origin && origin !== new URL(request.url).origin) throw new AppError('Request origin is not allowed.', 403);
    if (!env.DB) throw new AppError('The checker is temporarily unavailable.', 503);
    if (!isAudioMlConfigured()) throw new AppError('The checker is not available yet.', 503);
    assertRequestSize(request.headers.get('content-length'), 'Please choose a clip under 15 MB.');
    await enforceProvenanceLimit(request, env.DB);

    const data = await request.formData();
    const audio = data.get('audio');
    if (!isValidAudioFile(audio)) {
      throw new AppError('Choose an MP3, WAV, M4A, AAC, OGG or WebM clip under 15 MB.');
    }
    const bytes = await audio.arrayBuffer();
    const detection = await getAudioMlClient().detectWatermark({ audio: bytes, mime: validatedAudioMime(audio, bytes) });
    return Response.json(
      {
        withyou: detection.withyou,
        watermarkDetected: detection.detected,
        probability: detection.probability,
        model: detection.model,
      },
      { headers: { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } },
    );
  } catch (error) {
    return failure(error);
  }
}
