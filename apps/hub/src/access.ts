/** Who may connect to a hub, and how many times from one address (decision 61, section 11a). */
import { timingSafeEqual } from 'node:crypto';

export const SOCKETS_PER_ADDRESS = 200;

export interface AccessOptions {
  edgeKey?: string | undefined;
  loadtestKey?: string | undefined;
  webOrigin?: string | undefined;
}

export interface Arrival {
  /** A request header by lower-case name; empty when absent. */
  header: (name: string) => string;
  remoteAddress: string;
}

function matches(sent: string, secret: string): boolean {
  const [x, y] = [Buffer.from(sent), Buffer.from(secret)];
  return x.length === y.length && timingSafeEqual(x, y);
}

export function createAccess({ edgeKey, loadtestKey, webOrigin }: AccessOptions) {
  const open = new Map<string, number>();
  const origin = webOrigin === undefined ? undefined : new URL(webOrigin).origin;
  let refused = 0;

  const viaRouter = ({ header }: Arrival): boolean =>
    edgeKey === undefined || matches(header('x-edge-key'), edgeKey);

  return {
    viaRouter,
    /** Whether a socket may be opened at all. */
    admits(arrival: Arrival): boolean {
      const from = arrival.header('origin');
      return viaRouter(arrival) && (origin === undefined || from === '' || from === origin);
    },
    /**
     * Counts a socket against its address. Returns how to give the place back, or undefined when the address
     * is full.
     */
    take(arrival: Arrival): (() => void) | undefined {
      if (loadtestKey !== undefined && matches(arrival.header('x-loadtest-key'), loadtestKey)) {
        return () => undefined;
      }
      // The router's word for the fan's address counts only with the edge key.
      const forwarded = edgeKey === undefined ? '' : arrival.header('x-client-ip');
      const address = forwarded || arrival.remoteAddress;
      const held = open.get(address) ?? 0;
      if (held >= SOCKETS_PER_ADDRESS) {
        refused += 1;
        return undefined;
      }
      open.set(address, held + 1);
      return () => {
        const left = (open.get(address) ?? 1) - 1;
        if (left > 0) open.set(address, left);
        else open.delete(address);
      };
    },
    get refused(): number {
      return refused;
    },
  };
}
export type Access = ReturnType<typeof createAccess>;
