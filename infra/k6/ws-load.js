// WebSocket load test (decision 38): many fans on one match, spread over the hubs.
//
//   k6 run -e WS_URLS=wss://hub-a.onrender.com,wss://hub-b.onrender.com \
//          -e EDGE_KEY=... -e LOADTEST_KEY=... infra/k6/ws-load.js
//
// EDGE_KEY is needed when the hubs require it (or point WS_URLS at the router, which adds it). LOADTEST_KEY
// lifts the 200-sockets-per-address cap. Delivery time is arrival minus the hub's own stamp on the ball, so it
// includes any difference between this machine's clock and the hub's: keep both on NTP.
import { check } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import { WebSocket } from 'k6/websockets';

const urls = (__ENV.WS_URLS || 'ws://localhost:8081,ws://localhost:8082').split(',');
const match = __ENV.MATCH || 'demo';
const sockets = Number(__ENV.SOCKETS || 1000);
const rampSeconds = Number(__ENV.RAMP_SECONDS || 30);
const holdSeconds = Number(__ENV.HOLD_SECONDS || 60);

const delivery = new Trend('ball_delivery', true);
const received = new Counter('balls_received');
// Balls bowled after joining: the replay on joining would arrive even if live delivery were broken.
const live = new Counter('live_balls');
const gaps = new Counter('seq_gaps');
const failed = new Rate('failed_connections');

export const options = {
  scenarios: {
    fans: {
      // One socket per virtual user, held for the whole run.
      executor: 'per-vu-iterations',
      vus: sockets,
      iterations: 1,
      maxDuration: `${rampSeconds + holdSeconds + 30}s`,
    },
  },
  summaryTrendStats: ['avg', 'med', 'p(95)', 'p(99)', 'max'],
  thresholds: {
    failed_connections: ['rate<0.01'],
    seq_gaps: ['count==0'],
    // At least half of what a 2.5 s match bowls while every socket is held.
    live_balls: [`count>${Math.floor((sockets * holdSeconds) / 2.5 / 2)}`],
  },
};

export default function () {
  // Arrivals are spread out, as fans are.
  const wait = ((__VU - 1) / sockets) * rampSeconds * 1000;
  setTimeout(open, wait);
}

function open() {
  const headers = {};
  if (__ENV.EDGE_KEY) headers['x-edge-key'] = __ENV.EDGE_KEY;
  if (__ENV.LOADTEST_KEY) headers['x-loadtest-key'] = __ENV.LOADTEST_KEY;
  const base = urls[__VU % urls.length];
  const socket = new WebSocket(`${base}/ws?matchId=${match}`, null, { headers });

  let opened = false;
  let done = false;
  let last;
  // The newest ball at the moment of joining, from the snapshot.
  let joinedAt = Infinity;

  socket.onopen = () => {
    opened = true;
    setTimeout(
      () => {
        done = true;
        socket.close();
      },
      (rampSeconds + holdSeconds) * 1000 - ((__VU - 1) / sockets) * rampSeconds * 1000,
    );
  };
  socket.onmessage = (event) => {
    const now = Date.now();
    const message = JSON.parse(event.data);
    if (message.type === 'ping') {
      socket.send(JSON.stringify({ type: 'pong', ts: message.ts }));
      return;
    }
    if (message.type === 'snapshot') joinedAt = message.state.seq;
    if (message.type !== 'ball') return;
    if (last !== undefined && message.seq !== last + 1) gaps.add(1);
    last = message.seq;
    received.add(1);
    // The recent balls sent on joining were stamped long ago; only those bowled since are timed.
    if (message.seq > joinedAt) {
      live.add(1);
      delivery.add(now - message.hubTs);
    }
  };
  socket.onclose = () => {
    // A socket the server ends before we do counts as failed, as does one that never opened.
    failed.add(!opened || !done);
    check(null, { 'held to the end': () => opened && done });
  };
  socket.onerror = () => {};
}
