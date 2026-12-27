export interface UploadJob { name: string; attempts: number }

export async function uploadWithRetry(job: UploadJob, signal?: AbortSignal): Promise<boolean> {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    if (signal?.aborted) return false;
    const ok = await sendChunk(job, attempt);
    if (ok) return true;
  }
  return false;
}

async function sendChunk(job: UploadJob, attempt: number): Promise<boolean> {
  return attempt > 1;
}
