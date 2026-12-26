// Production smoke test (decision 65), run by hand against the public address:
//
//   node scripts/smoke.mjs https://krikbuzz.<account>.workers.dev
//
// It signs up one throwaway account, so each run leaves a user behind. Signups are limited to 5 an hour.
import { randomUUID } from 'node:crypto';

const base = process.argv[2]?.replace(/\/$/, '');
if (!base) {
  console.error('usage: node scripts/smoke.mjs <public address>');
  process.exit(1);
}

/** Free services take about a minute to wake. */
const WAKE_MS = 90_000;
const WATCH_MS = 10_000;

async function call(path, body) {
  const response = await fetch(base + path, {
    signal: AbortSignal.timeout(WAKE_MS),
    ...(body === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
  });
  if (!response.ok) throw new Error(`${path} answered ${response.status}: ${await response.text()}`);
  return response.json();
}

function check(ok, what) {
  if (!ok) throw new Error(what);
  console.log(`ok  ${what}`);
}

/** The `seq` of every ball on the live socket over `WATCH_MS`, from the replay onwards. */
function watch() {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`${base.replace(/^http/, 'ws')}/ws?matchId=demo`);
    const seqs = [];
    let timer = setTimeout(() => {
      socket.close();
      reject(new Error('the socket did not open'));
    }, WAKE_MS);
    socket.addEventListener('open', () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        socket.close();
        resolve(seqs);
      }, WATCH_MS);
    });
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.type === 'ball') seqs.push(message.seq);
    });
    socket.addEventListener('close', (event) => {
      clearTimeout(timer);
      reject(new Error(`the socket closed early (${event.code})`));
    });
  });
}

try {
  check((await call('/api/health')).status === 'ok', 'health');

  const password = randomUUID();
  const { token } = await call('/api/auth/signup', {
    email: `smoke-${randomUUID()}@krikbuzz.invalid`,
    password,
    name: 'Smoke test',
  });
  check(typeof token === 'string' && token.length > 0, 'signup returns a token');

  const seqs = await watch();
  // 12 replayed, then at least one every 3 s.
  check(seqs.length >= 15, `${seqs.length} balls in ${WATCH_MS / 1000} s on the socket`);
  check(
    seqs.every((seq, i) => i === 0 || seq === seqs[i - 1] + 1),
    'no gap or repeat on the socket',
  );

  const since = seqs.at(-1) - 10;
  const { balls } = await call(`/api/matches/demo/balls?since=${since}`);
  check(balls.length >= 10 && balls[0].seq === since + 1, 'balls since');
  console.log('smoke test passed');
} catch (error) {
  console.error(`FAILED  ${error.message}`);
  process.exit(1);
}
