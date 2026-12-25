import { loadDbEnv } from './env.js';
import { runMigrations } from './migrate.js';

const { DATABASE_URL } = loadDbEnv();
await runMigrations(DATABASE_URL);
console.log('migrations applied');
