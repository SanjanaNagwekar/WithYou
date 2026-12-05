import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const migrationsDirectory = fileURLToPath(new URL('../drizzle/', import.meta.url));

/** Every checked-in D1 migration, in apply order (`0000_…`, `0001_…`, …). */
export function migrationFiles() {
  return readdirSync(migrationsDirectory)
    .filter((name) => /^\d{4}_.+\.sql$/.test(name))
    .sort()
    .map((name) => `${migrationsDirectory}${name}`);
}
