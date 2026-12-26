// `pnpm dev` (section 13): the API, two hubs, the router stand-in and the web app, each a local process.
// Run `pnpm build` first. The API needs Postgres: set it up in apps/api/.env (infra/README.md).
import { spawn } from 'node:child_process';

const ROUTER_PORT = 8787;

function start(name, command, args, env = {}) {
  // `.env` files never override what is set here.
  const child = spawn(command, args, {
    stdio: 'inherit',
    env: { ...process.env, ...env },
    // pnpm is a script on Windows.
    shell: command === 'pnpm' && process.platform === 'win32',
  });
  child.on('exit', (code) => {
    console.log(`${name} stopped (${code ?? 'killed'})`);
  });
  return child;
}

const node = process.execPath;
const hub = (id, port) =>
  start(`hub ${id}`, node, ['--env-file-if-exists=apps/hub/.env', 'apps/hub/dist/main.js'], {
    PORT: String(port),
    HUB_ID: id,
  });

start('api', node, ['--env-file-if-exists=apps/api/.env', 'apps/api/dist/main.js'], {
  HUB_URLS: 'a=http://localhost:8081,b=http://localhost:8082',
});
hub('a', 8081);
hub('b', 8082);
start('router', node, ['apps/router/dist/local-main.js'], { PORT: String(ROUTER_PORT) });
start('web', 'pnpm', ['--filter', '@krikbuzz/web', 'dev'], {
  NEXT_PUBLIC_WS_URL: `ws://localhost:${ROUTER_PORT}`,
});
