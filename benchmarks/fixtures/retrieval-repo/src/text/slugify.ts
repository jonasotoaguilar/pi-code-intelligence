import { normalize } from "./normalize.ts";

export function slugify(title: string): string {
  return normalize(title).replaceAll(/[^a-z0-9-]/g, "");
}
