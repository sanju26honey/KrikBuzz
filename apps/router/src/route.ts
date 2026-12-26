/** Where a request goes and what it carries (decision 47). Shared by the Worker and the local stand-in. */

export interface RouterEnv {
  API_URL: string;
  HUB_A_URL: string;
  HUB_B_URL: string;
  /** Proves to the services that a request came through here. */
  EDGE_KEY?: string | undefined;
}

export interface Route {
  /** A socket upgrade is only for `/ws`. */
  socket: boolean;
  /** In the order to try them. */
  urls: string[];
}

export function route(url: URL, env: RouterEnv, random: () => number = Math.random): Route | undefined {
  const { pathname, search } = url;
  const at = (base: string, path = pathname) => new URL(path + search, base).href;
  if (pathname === '/ws') {
    // Either hub serves any fan: a random pick spreads them, the other is the fallback.
    const hubs = random() < 0.5 ? [env.HUB_A_URL, env.HUB_B_URL] : [env.HUB_B_URL, env.HUB_A_URL];
    return { socket: true, urls: hubs.map((hub) => at(hub)) };
  }
  if (pathname.startsWith('/api/') || pathname === '/metrics') {
    return { socket: false, urls: [at(env.API_URL)] };
  }
  if (pathname === '/metrics/hub-a') return { socket: false, urls: [at(env.HUB_A_URL, '/metrics')] };
  if (pathname === '/metrics/hub-b') return { socket: false, urls: [at(env.HUB_B_URL, '/metrics')] };
  return undefined;
}

/**
 * The headers to send on. Whatever the client claimed about itself in the router's own headers is dropped.
 * The fan's address needs a header of its own: Cloudflare overwrites `CF-Connecting-IP` on the way to
 * another zone.
 */
export function forwardedHeaders(
  incoming: Iterable<[string, string]>,
  env: RouterEnv,
  clientIp: string | undefined,
): [string, string][] {
  const dropped = new Set(['host', 'x-edge-key', 'x-client-ip']);
  const headers = [...incoming].filter(([name]) => !dropped.has(name.toLowerCase()));
  if (env.EDGE_KEY !== undefined) headers.push(['x-edge-key', env.EDGE_KEY]);
  if (clientIp !== undefined) headers.push(['x-client-ip', clientIp]);
  return headers;
}
