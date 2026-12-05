// Applies drizzle/*.sql migrations to a local D1 state directory, once each.
//
//   npm run db:migrate:local                         # .wrangler/state
//   npm run db:migrate:local -- --persist-to <dir>   # another local state
//   npm run db:migrate:local -- --from 0008          # state migrated by hand before this script existed
//
// Applied migration names are recorded in <persist-to>/withyou-migrations.json,
// so re-running only applies new files.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrationFiles } from './migrations.mjs';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const wrangler = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url));
const config = fileURLToPath(new URL('../dist/server/wrangler.json', import.meta.url));

export function applyLocalMigrations(persistTo, { from = '0000', stdio = 'inherit' } = {}) {
  if (!existsSync(config)) {
    throw new Error('dist/server/wrangler.json is missing. Run `npm run build` first.');
  }
  mkdirSync(persistTo, { recursive: true });
  const ledgerPath = join(persistTo, 'withyou-migrations.json');
  const applied = new Set(readLedger(ledgerPath));
  for (const migration of migrationFiles()) {
    const name = basename(migration);
    if (applied.has(name)) continue;
    if (name < from) {
      applied.add(name);
      continue;
    }
    execFileSync(
      process.execPath,
      [wrangler, 'd1', 'execute', 'DB', '--local', '--config', config, '--persist-to', persistTo, '--file', migration],
      { cwd: projectRoot, stdio },
    );
    applied.add(name);
    writeFileSync(ledgerPath, `${JSON.stringify([...applied].sort(), null, 2)}\n`);
  }
  writeFileSync(ledgerPath, `${JSON.stringify([...applied].sort(), null, 2)}\n`);
}

// Read without a separate existence check, so the file cannot change between check and read.
function readLedger(ledgerPath) {
  try {
    return JSON.parse(readFileSync(ledgerPath, 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
}

function argument(name) {
  const index = process.argv.indexOf(name);
  return index > -1 ? process.argv[index + 1] : undefined;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  applyLocalMigrations(argument('--persist-to') ?? '.wrangler/state', { from: argument('--from') ?? '0000' });
}
