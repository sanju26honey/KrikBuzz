import { describe, expect, it } from 'vitest';
import { type Arrival, createAccess, SOCKETS_PER_ADDRESS } from '../src/access.js';

const arrival = (headers: Record<string, string> = {}, remoteAddress = '10.0.0.1'): Arrival => ({
  header: (name) => headers[name] ?? '',
  remoteAddress,
});
const EDGE = 'edge-key-of-sixteen-chars';
const LOAD = 'load-key-of-sixteen-chars';

function fill(access: ReturnType<typeof createAccess>, from: Arrival): (() => void)[] {
  return Array.from({ length: SOCKETS_PER_ADDRESS }, () => access.take(from)!);
}

describe('hub access', () => {
  it('asks for the edge key and the web origin when they are set', () => {
    const access = createAccess({ edgeKey: EDGE, webOrigin: 'https://web.test/' });
    expect(access.admits(arrival())).toBe(false);
    expect(access.admits(arrival({ 'x-edge-key': 'wrong' }))).toBe(false);
    expect(access.admits(arrival({ 'x-edge-key': EDGE }))).toBe(true);
    expect(access.admits(arrival({ 'x-edge-key': EDGE, origin: 'https://web.test' }))).toBe(true);
    expect(access.admits(arrival({ 'x-edge-key': EDGE, origin: 'https://other.test' }))).toBe(false);
    expect(createAccess({}).admits(arrival({ origin: 'https://other.test' }))).toBe(true);
  });

  it('caps the sockets of one address and frees a place when one closes', () => {
    const access = createAccess({});
    const [first] = fill(access, arrival());
    expect(access.take(arrival())).toBeUndefined();
    expect(access.refused).toBe(1);
    expect(access.take(arrival({}, '10.0.0.2'))).toBeDefined();
    first!();
    expect(access.take(arrival())).toBeDefined();
  });

  it('counts by the address the router names, only with the edge key', () => {
    const trusted = createAccess({ edgeKey: EDGE });
    fill(trusted, arrival({ 'x-client-ip': '1.1.1.1' }));
    expect(trusted.take(arrival({ 'x-client-ip': '1.1.1.1' }))).toBeUndefined();
    expect(trusted.take(arrival({ 'x-client-ip': '2.2.2.2' }))).toBeDefined();

    const open = createAccess({});
    fill(open, arrival({ 'x-client-ip': '1.1.1.1' }));
    expect(open.take(arrival({ 'x-client-ip': '2.2.2.2' }))).toBeUndefined();
  });

  it('lets the load test past the cap', () => {
    const access = createAccess({ loadtestKey: LOAD });
    fill(access, arrival());
    expect(access.take(arrival({ 'x-loadtest-key': LOAD }))).toBeDefined();
    expect(access.take(arrival({ 'x-loadtest-key': 'wrong' }))).toBeUndefined();
  });
});
