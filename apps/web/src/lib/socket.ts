/** A `/ws` connection that keeps itself open: backoff with full jitter, silence watchdog, instant retry. */
import {
  type ClientMessage,
  LIMITS,
  type ServerMessage,
  ServerMessage as Schema,
  WS_CLOSE,
} from '@krikbuzz/contracts';

export type Connection = 'connecting' | 'live' | 'reconnecting' | 'offline' | 'rejected';

const BASE_DELAY_MS = 500;
const MAX_DELAY_MS = 10_000;
/** The hub pings every 20 s, so longer silence means the link is dead. */
const SILENCE_MS = 35_000;
/** On waking or changing network, a socket quiet this long is replaced: balls normally come every few seconds. */
const STALE_MS = 8000;

export interface SocketOptions {
  matchId: string;
  /** Asked on every connect; undefined asks the hub for its recent balls only. */
  since: () => number | undefined;
  onMessage: (message: ServerMessage) => void;
  onStatus: (status: Connection) => void;
  /** Given a way to write to whichever socket is open; false when none is. */
  bind?: (send: (message: ClientMessage) => boolean) => void;
  url?: string;
  create?: (url: string) => WebSocket;
}

export function defaultSocketUrl(): string {
  return process.env.NEXT_PUBLIC_WS_URL ?? `ws://${globalThis.location.hostname}:8081`;
}

/**
 * How long a ball took to reach the screen (decision 26). Two frames: the first callback runs before the
 * paint, the second after it. A hidden page paints nothing, so it reports nothing.
 */
function reportPaint(socket: WebSocket, seq: number, received: number): void {
  const frame = globalThis.requestAnimationFrame as typeof requestAnimationFrame | undefined;
  if (!frame || globalThis.document.visibilityState === 'hidden') return;
  frame(() => {
    frame(() => {
      const paintMs = Math.min(60_000, performance.now() - received);
      if (socket.readyState === 1) socket.send(JSON.stringify({ type: 'ack', seq, paintMs }));
    });
  });
}

export function openSocket(options: SocketOptions): () => void {
  const create = options.create ?? ((url: string) => new WebSocket(url));
  const base = options.url ?? defaultSocketUrl();
  let socket: WebSocket | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let attempts = 0;
  let stopped = false;
  let lastHeard = 0;

  const drop = (): void => {
    clearTimeout(watchdog);
    if (!socket) return;
    socket.onopen = socket.onmessage = socket.onclose = null;
    socket.close();
    socket = undefined;
  };

  const later = (): void => {
    drop();
    options.onStatus(globalThis.navigator.onLine ? 'reconnecting' : 'offline');
    const ceiling = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** attempts);
    attempts += 1;
    clearTimeout(retry);
    retry = setTimeout(connect, Math.random() * ceiling);
  };

  const alive = (): void => {
    lastHeard = Date.now();
    clearTimeout(watchdog);
    watchdog = setTimeout(later, SILENCE_MS);
  };

  function connect(): void {
    if (stopped) return;
    clearTimeout(retry);
    drop();
    const since = options.since();
    const query = since === undefined ? '' : `&since=${since}`;
    const next = create(`${base}/ws?matchId=${options.matchId}${query}`);
    socket = next;
    alive();
    // Not on `open`: a hub over its per-address cap accepts and then closes, and that must still back off.
    let heard = false;
    next.onmessage = (event: MessageEvent<string>) => {
      alive();
      if (!heard) {
        heard = true;
        attempts = 0;
        options.onStatus('live');
      }
      let json: unknown;
      try {
        json = JSON.parse(event.data);
      } catch {
        return;
      }
      const parsed = Schema.safeParse(json);
      if (!parsed.success) return;
      if (parsed.data.type === 'ping') {
        next.send(JSON.stringify({ type: 'pong', ts: parsed.data.ts }));
        return;
      }
      const received = performance.now();
      options.onMessage(parsed.data);
      if (parsed.data.type === 'ball' && parsed.data.seq % LIMITS.ackEvery === 0) {
        reportPaint(next, parsed.data.seq, received);
      }
    };
    next.onclose = (event) => {
      if (event.code === WS_CLOSE.badRequest) {
        drop();
        options.onStatus('rejected');
        return;
      }
      later();
    };
  }

  const wake = (): void => {
    if (globalThis.document.visibilityState === 'hidden') return;
    if (socket?.readyState === 1 && Date.now() - lastHeard < STALE_MS) return;
    attempts = 0;
    connect();
  };
  const lost = (): void => {
    later();
    options.onStatus('offline');
  };
  globalThis.addEventListener('online', wake);
  globalThis.addEventListener('offline', lost);
  globalThis.document.addEventListener('visibilitychange', wake);

  options.bind?.((message) => {
    if (socket?.readyState !== 1) return false;
    socket.send(JSON.stringify(message));
    return true;
  });

  // With no network at all there is nothing to wait for before saying so.
  options.onStatus(globalThis.navigator.onLine ? 'connecting' : 'offline');
  connect();

  return () => {
    stopped = true;
    clearTimeout(retry);
    drop();
    globalThis.removeEventListener('online', wake);
    globalThis.removeEventListener('offline', lost);
    globalThis.document.removeEventListener('visibilitychange', wake);
  };
}
