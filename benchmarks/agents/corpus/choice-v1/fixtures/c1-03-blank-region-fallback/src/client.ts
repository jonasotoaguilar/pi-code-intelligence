import { effectiveRegion } from "./region.ts";

export function createClient(region?: string): string {
  return effectiveRegion(region);
}
