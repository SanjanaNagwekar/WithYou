import { AppError } from '@/lib/errors';
import { getAudioMlClient } from '@/lib/providers/audio-ml';

/** 4-bit WithYou scheme tag + 12 random bits (ADR 0004). */
export const WATERMARK_TAG = 0b1011;
export const MIN_EMBED_DETECTION_SCORE = 0.5;

export function newWatermarkPayload(
  randomBytes: (length: number) => Uint8Array = (length) => crypto.getRandomValues(new Uint8Array(length)),
): number {
  const [high, low] = randomBytes(2);
  return (WATERMARK_TAG << 12) | (((high << 8) | low) & 0x0fff);
}

export type WatermarkedKeepsake = {
  audio: ArrayBuffer;
  payload: number;
  model: string;
  detectionScore: number;
};

/**
 * Watermark synthesized audio before it is stored. Fails closed: if the service is down
 * or the mark is not detectable on the stored bytes, nothing is saved.
 */
export async function watermarkKeepsake(audio: ArrayBuffer): Promise<WatermarkedKeepsake> {
  const payload = newWatermarkPayload();
  const result = await getAudioMlClient().embedWatermark({ audio, payload });
  if (result.detectionScore < MIN_EMBED_DETECTION_SCORE) {
    throw new AppError('This keepsake could not be marked as synthetic, so it was not saved. Please try again.', 502);
  }
  return { audio: result.audio, payload, model: result.model, detectionScore: result.detectionScore };
}
