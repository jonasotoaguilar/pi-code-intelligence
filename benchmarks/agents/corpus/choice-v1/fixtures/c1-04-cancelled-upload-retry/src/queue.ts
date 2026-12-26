import { uploadWithRetry } from "./upload.ts";

export async function runJob(name: string, signal?: AbortSignal): Promise<boolean> {
  return uploadWithRetry({ name, attempts: 0 }, signal);
}
