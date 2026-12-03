import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Miniflare } from 'miniflare';

const migrationsDirectory = fileURLToPath(new URL('../../drizzle/', import.meta.url));

/** Every checked-in migration in apply order, so new migrations need no test edits. */
async function migrationFiles(): Promise<string[]> {
  return (await readdir(migrationsDirectory))
    .filter((name) => /^\d{4}_.+\.sql$/.test(name))
    .sort()
    .map((name) => `${migrationsDirectory}${name}`);
}

export async function createTestRuntime() {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default { fetch() { return new Response("test runtime") } }',
    d1Databases: ['DB'],
    r2Buckets: ['BUCKET'],
  });
  const db = await runtime.getD1Database('DB');
  const bucket = await runtime.getR2Bucket('BUCKET');

  for (const migration of await migrationFiles()) {
    const sql = await readFile(migration, 'utf8');
    for (const statement of sql.split('--> statement-breakpoint').map((part) => part.trim())) {
      if (statement) await db.prepare(statement).run();
    }
  }
  return { runtime, db, bucket };
}

export function audioFixture(name = 'sample.wav') {
  return new File([minimalWav()], name, { type: 'audio/wav' });
}

export function minimalWav(): ArrayBuffer {
  return Uint8Array.from([
    82, 73, 70, 70, 36, 0, 0, 0, 87, 65, 86, 69, 102, 109, 116, 32,
    16, 0, 0, 0, 1, 0, 1, 0, 64, 31, 0, 0, 128, 62, 0, 0,
    2, 0, 16, 0, 100, 97, 116, 97, 0, 0, 0, 0,
  ]).buffer;
}

/** A valid 8 kHz mono PCM WAV with `seconds` of a seeded tone (distinct bytes per seed). */
export function toneWav(seconds = 1, seed = 1): ArrayBuffer {
  const rate = 8000;
  const count = Math.floor(rate * seconds);
  const buffer = new ArrayBuffer(44 + count * 2);
  const view = new DataView(buffer);
  const ascii = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index += 1) view.setUint8(offset + index, value.charCodeAt(index));
  };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + count * 2, true);
  ascii(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, 'data');
  view.setUint32(40, count * 2, true);
  for (let index = 0; index < count; index += 1) {
    view.setInt16(44 + index * 2, Math.round(Math.sin((2 * Math.PI * (150 + seed * 37) * index) / rate) * 8000), true);
  }
  return buffer;
}

export function toneFile(name: string, seconds = 1, seed = 1) {
  return new File([toneWav(seconds, seed)], name, { type: 'audio/wav' });
}
