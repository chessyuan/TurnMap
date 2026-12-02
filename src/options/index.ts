import { openDataService } from '../background/database';
import { mountExport } from '../content/ui/export';
import { problem, report } from '../content/ui/settings/controls';
import { mountOptions } from './app';
import { createOptionsHistory } from './history-source';

let active: AbortController | undefined;

async function start() {
  if (active) return;
  const lifetime = active = new AbortController();
  const status = document.getElementById('page-status')!;
  try {
    const opened = await openDataService(lifetime.signal);
    if (!opened.ok) {
      if (!lifetime.signal.aborted) report(status, problem(opened.error), true);
      return;
    }
    const data = opened.value;
    if (lifetime.signal.aborted) { data.close(); return; }
    lifetime.signal.addEventListener('abort', () => data.close(), { once: true });
    mountOptions(document, { ...data, history: createOptionsHistory() }, mountExport, lifetime.signal);
  } catch {
    if (!lifetime.signal.aborted) report(status, '无法打开 TurnMap 本地数据，请刷新页面重试。', true);
  }
}

window.addEventListener('pageshow', () => { void start(); });
window.addEventListener('pagehide', () => { active?.abort(); active = undefined; });
void start();
