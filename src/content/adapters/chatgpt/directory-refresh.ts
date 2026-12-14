import type { Result } from '../../../shared';
import { accessDenied } from './account-history';
import type { DirectoryPage } from './turn-directory';

type Check = (signal: AbortSignal) => Promise<Result<DirectoryPage> | undefined>;

/** One low-priority head check per visible conversation. Explicit reads always take precedence. */
export function silentRefresh(doc: Document, life: AbortSignal, check: Check) {
  const view = doc.defaultView!;
  const listeners = new AbortController();
  const { signal } = listeners;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let request: AbortController | undefined;
  let earliest = 0;
  let failures = 0;
  let legacy = false;
  let due = Infinity;

  function cancel() {
    clearTimeout(timer);
    due = Infinity;
    request?.abort();
    request = undefined;
  }
  function schedule(delay = 60_000) {
    if (signal.aborted || doc.hidden || view.navigator.onLine === false || request) return;
    const now = Date.now();
    const at = Math.max(earliest, now + delay);
    // A timer left pending across sleep may still have its old remaining delay.
    if (due >= now && due <= at) return;
    clearTimeout(timer);
    due = at;
    timer = setTimeout(run, at - Date.now());
  }
  function completed(page?: Result<DirectoryPage>) {
    cancel();
    if (page && !page.ok) {
      const error = page.error;
      if (accessDenied(error)) {
        earliest = Infinity; // A successful explicit read can resume checks.
        return;
      }
      const delay = error.code === 'BUSY' ? 300_000 : Math.min(300_000, 15_000 * 2 ** Math.min(failures, 5));
      failures++;
      earliest = Date.now() + delay;
      schedule(delay);
      return;
    }
    failures = 0;
    earliest = 0;
    if (page) legacy = !!page.value.fullGraph;
    // Older endpoints can return the entire conversation even for a single turn.
    if (!legacy) schedule();
  }
  async function run() {
    due = Infinity;
    if (signal.aborted || doc.hidden || view.navigator.onLine === false) return;
    const current = request = new AbortController();
    let result: Result<DirectoryPage> | undefined;
    try { result = await check(current.signal); }
    catch { result = { ok: false, error: { code: 'UNAVAILABLE', message: '目录读取中断。' } }; }
    if (current.signal.aborted) return;
    request = undefined;
    completed(result);
    earliest = Math.max(earliest, Date.now() + (legacy ? 60_000 : 15_000));
  }
  const soon = () => schedule(1200);
  const resume = () => { if (doc.hidden) cancel(); else soon(); };
  doc.addEventListener('visibilitychange', resume, { signal });
  doc.addEventListener('freeze', cancel, { signal });
  doc.addEventListener('resume', resume, { signal });
  view.addEventListener('online', soon, { signal });
  view.addEventListener('offline', cancel, { signal });
  view.addEventListener('focus', soon, { signal });
  function stop() {
    cancel();
    listeners.abort();
    life.removeEventListener('abort', stop);
  }
  life.addEventListener('abort', stop, { once: true });
  schedule();
  return { soon, cancel, completed, stop };
}
