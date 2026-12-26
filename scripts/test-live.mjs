// Real LLM calls (decision 63). Keys come from the environment or apps/api/.env; never run automatically.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

if (existsSync('apps/api/.env')) process.loadEnvFile('apps/api/.env');
const { status } = spawnSync('pnpm --filter @krikbuzz/core exec vitest run test/live.test.ts', {
  stdio: 'inherit',
  shell: true,
  env: { ...process.env, LIVE_LLM: '1' },
});
process.exit(status ?? 1);
