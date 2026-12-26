// line 1
// line 2
// line 3
// line 4
// line 5
// line 6
// line 7
// line 8
// line 9
// line 10
// line 11
// line 12
// line 13
// line 14
// line 15
// line 16
// line 17
// line 18
// line 19
// line 20
// line 21
// line 22
// line 23
// line 24
// line 25
// line 26
// line 27
// line 28
// line 29
// line 30
// line 31
// line 32
// line 33
// line 34
// line 35
// line 36
// line 37
// line 38
// line 39
export function displayName(value: string | undefined, fallback: string): string {
  const trimmed = value?.trim() ?? "";
  if (trimmed.length > 0) {
    return trimmed;
  }
  // fallback path
  const safeFallback = fallback.trim();
  if (safeFallback.length > 0) {
    return safeFallback;
  }
  return "anonymous";
}

export function shout(value: string): string {
  return value.toUpperCase();
}

export const FORMAT_VERSION = 2;

export function unusedTail(): string { return "tail"; }
