/** 32-bit finaliser (murmur3 fmix32): integer-only, so identical on every machine. */
function mix(h: number): number {
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Counter-based randomness: a value in [0, 1) that depends only on its inputs, so an override changes
 * what follows from the new state but never later balls' random numbers (ARCHITECTURE 5a).
 */
export function draw(seed: number, seq: number, drawNo: number): number {
  return mix(mix(mix(seed | 0) ^ seq) ^ drawNo) / 0x1_0000_0000;
}
