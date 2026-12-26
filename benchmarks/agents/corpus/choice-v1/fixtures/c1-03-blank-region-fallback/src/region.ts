const DEFAULT_REGION = "eu-west-1";
const FALLBACK_REGION = "us-east-1";

export function effectiveRegion(region: string | undefined): string {
  if (region === undefined) return DEFAULT_REGION;
  const trimmed = region.trim();
  return trimmed || FALLBACK_REGION;
}
