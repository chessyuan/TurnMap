import type { ErrorCode, Result } from '../shared';
import { failure } from './protocol';

export function transientWorkerError(code: ErrorCode) {
  return code === 'UNAVAILABLE' || code === 'STORAGE_BLOCKED';
}

export function waitForReconnect(attempt: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  const delay = Math.min(10_000, 150 * 2 ** Math.min(attempt, 7));
  return new Promise(resolve => {
    function finish() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    }
    const timer = setTimeout(finish, delay);
    signal?.addEventListener('abort', finish, { once: true });
  });
}

/** Only reads and timestamped, idempotent snapshot writes may use this retry path. */
export async function retryWorker<T>(request: () => Promise<Result<T>>, signal?: AbortSignal): Promise<Result<T>> {
  let attempt = 0;
  while (!signal?.aborted) {
    let result: Result<T>;
    try { result = await request(); }
    catch { result = failure('UNAVAILABLE', 'The extension worker did not reply.'); }
    if (result.ok || !transientWorkerError(result.error.code) || !chrome.runtime?.id) return result;
    await waitForReconnect(attempt++, signal);
  }
  return failure('ABORTED', 'Request cancelled.');
}
