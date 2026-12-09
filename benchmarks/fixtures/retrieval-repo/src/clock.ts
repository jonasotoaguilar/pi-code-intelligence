/** Wall clock behind one seam; tests and benchmarks never stub a global. */
export function now(): number {
  return Date.now();
}
