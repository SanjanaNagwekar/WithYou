/**
 * Spoken-consent challenges (ADR 0003). A fixed statement plus random words makes each
 * phrase single-use: an old recording, or the voice sample itself, cannot be replayed.
 */
export const CONSENT_STATEMENT = 'I am the speaker and I consent to having my voice preserved.';
export const CONSENT_RANDOM_WORDS = 4;
export const CONSENT_CHALLENGE_TTL_MS = 10 * 60 * 1000;
export const CONSENT_ATTEMPTS_PER_DAY = 10;
export const CONSENT_CHALLENGES_PER_HOUR = 20;

/** 256 concrete, distinct, easy-to-pronounce words: 4 draws give 2^32 combinations. */
export const CONSENT_WORDS = [
  'acorn', 'admiral', 'almond', 'amber', 'anchor', 'antler', 'apple', 'apricot', 'arcade', 'archer',
  'arrow', 'artist', 'atlas', 'autumn', 'avocado', 'badger', 'bagel', 'balcony', 'ballad', 'bamboo',
  'banjo', 'banner', 'barley', 'barrel', 'basket', 'beacon', 'beaver', 'bicycle', 'biscuit', 'blanket',
  'blossom', 'bonfire', 'bramble', 'bridge', 'broccoli', 'bubble', 'bucket', 'buffalo', 'bugle', 'butter',
  'button', 'cabbage', 'cactus', 'camel', 'candle', 'canoe', 'canyon', 'captain', 'caravan', 'carpet',
  'carrot', 'castle', 'cedar', 'cello', 'cherry', 'chestnut', 'chimney', 'cinnamon', 'circus', 'clover',
  'cobalt', 'coconut', 'comet', 'compass', 'copper', 'coral', 'cotton', 'cougar', 'cowboy', 'cradle',
  'crayon', 'cricket', 'crystal', 'cucumber', 'cupboard', 'curtain', 'cypress', 'daffodil', 'dahlia', 'daisy',
  'dancer', 'denim', 'desert', 'diamond', 'dolphin', 'domino', 'donkey', 'dragon', 'drummer', 'eagle',
  'easel', 'eclipse', 'elbow', 'elephant', 'ember', 'emerald', 'engine', 'falcon', 'feather', 'ferry',
  'fiddle', 'figure', 'flannel', 'flamingo', 'forest', 'fountain', 'fossil', 'garden', 'garlic', 'giraffe',
  'ginger', 'glacier', 'goblet', 'gondola', 'gopher', 'granite', 'guitar', 'hammock', 'harbor', 'harvest',
  'hazel', 'hedgehog', 'helmet', 'hermit', 'hickory', 'honey', 'horizon', 'husky', 'iceberg', 'igloo',
  'indigo', 'island', 'ivory', 'jacket', 'jaguar', 'jasmine', 'jelly', 'jigsaw', 'journey', 'juniper',
  'kangaroo', 'kettle', 'kitten', 'koala', 'ladder', 'lagoon', 'lantern', 'lemon', 'lettuce', 'lighthouse',
  'lily', 'lobster', 'locket', 'lumber', 'magnet', 'mango', 'maple', 'marble', 'meadow', 'melon',
  'mermaid', 'meteor', 'mitten', 'monkey', 'mosaic', 'muffin', 'mustard', 'napkin', 'nectar', 'nickel',
  'noodle', 'nutmeg', 'oasis', 'octopus', 'olive', 'onion', 'orange', 'orchard', 'orchid', 'otter',
  'oyster', 'paddle', 'pancake', 'panther', 'parrot', 'parsley', 'peanut', 'pebble', 'pelican', 'pencil',
  'penguin', 'pepper', 'piano', 'pickle', 'pigeon', 'pillow', 'pinecone', 'pirate', 'pistachio', 'planet',
  'pocket', 'poppy', 'potato', 'pretzel', 'pumpkin', 'puppet', 'quilt', 'rabbit', 'raccoon', 'radish',
  'rainbow', 'raven', 'ribbon', 'river', 'robin', 'rocket', 'saddle', 'salmon', 'sandal', 'sapphire',
  'satellite', 'scarecrow', 'seashell', 'shadow', 'sherbet', 'silver', 'skater', 'sparrow', 'spider', 'spinach',
  'squirrel', 'statue', 'sunflower', 'sweater', 'tadpole', 'tambourine', 'teapot', 'thimble', 'thunder', 'tiger',
  'timber', 'toffee', 'tomato', 'tornado', 'tortoise', 'trumpet', 'tulip', 'turnip', 'turtle', 'umbrella',
  'unicorn', 'valley', 'velvet', 'violet', 'violin', 'volcano',
] as const;

export function createConsentPhrase(
  randomBytes: (length: number) => Uint8Array = (length) => crypto.getRandomValues(new Uint8Array(length)),
): string {
  const picked = new Set<string>();
  while (picked.size < CONSENT_RANDOM_WORDS) {
    for (const byte of randomBytes(CONSENT_RANDOM_WORDS)) {
      if (picked.size < CONSENT_RANDOM_WORDS) picked.add(CONSENT_WORDS[byte]);
    }
  }
  const words = [...picked];
  return `${CONSENT_STATEMENT} ${words.map((word, index) => (index === 0 ? capitalize(word) : word)).join(' ')}.`;
}

function capitalize(word: string) {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

export type ConsentTier = 'attested' | 'verified';

/** SQL fragment shared by every path that invalidates a verification. */
export const DOWNGRADE_CONSENT_SQL =
  "consent_tier='attested',consent_verified_at=NULL,consent_similarity=NULL,consent_transcript_score=NULL,consent_reference_recording_id=NULL,consent_evidence_key=NULL";
