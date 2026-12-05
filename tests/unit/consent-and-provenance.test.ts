import { describe, expect, it, vi } from 'vitest';

vi.mock('cloudflare:workers', () => ({ env: {} }));

import { CONSENT_STATEMENT, CONSENT_WORDS, createConsentPhrase } from '@/lib/consent';
import { WATERMARK_TAG, newWatermarkPayload } from '@/lib/provenance';

describe('consent phrases', () => {
  it('uses 256 distinct single words so four draws give 2^32 phrases', () => {
    expect(CONSENT_WORDS).toHaveLength(256);
    expect(new Set(CONSENT_WORDS).size).toBe(256);
    for (const word of CONSENT_WORDS) expect(word).toMatch(/^[a-z]+$/);
  });

  it('appends four distinct random words to the fixed statement', () => {
    const phrase = createConsentPhrase(() => Uint8Array.from([0, 1, 2, 3]));
    expect(phrase).toBe(`${CONSENT_STATEMENT} Acorn admiral almond amber.`);
  });

  it('redraws duplicates instead of repeating a word', () => {
    const draws = [Uint8Array.from([5, 5, 5, 5]), Uint8Array.from([5, 6, 7, 8])];
    const phrase = createConsentPhrase(() => draws.shift() ?? Uint8Array.from([9, 9, 9, 9]));
    const words = phrase.replace(CONSENT_STATEMENT, '').replace('.', '').trim().toLowerCase().split(' ');
    expect(new Set(words).size).toBe(4);
  });
});

describe('watermark payloads', () => {
  it('keeps the 4-bit WithYou tag and 12 random bits', () => {
    expect(newWatermarkPayload(() => Uint8Array.from([0xff, 0xff]))).toBe(0xbfff);
    expect(newWatermarkPayload(() => Uint8Array.from([0, 0]))).toBe(0xb000);
    expect(newWatermarkPayload() >> 12).toBe(WATERMARK_TAG);
  });
});
