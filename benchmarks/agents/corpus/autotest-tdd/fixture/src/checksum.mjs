/** Deterministic rolling checksum over a fixed iteration count (CPU work fixture). */
export function rollingChecksum(iterations = 250_000) {
  let acc = 17;
  for (let index = 0; index < iterations; index += 1) {
    acc = (acc * 33 + index) % 2147483647;
  }
  return acc;
}
