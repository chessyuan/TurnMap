import type { FeatureContext, FeatureDataService, FeatureSection, TurnMapSettings } from '../shared';
import { mountPrompts } from '../content/ui/prompts';
import { mountSettings } from '../content/ui/settings';
import { problem, report } from '../content/ui/settings/controls';
import { mountData } from './data';

const titles = { settings: '设置', export: '导出', prompts: 'MyPrompts', data: '数据管理' } satisfies Record<FeatureSection, string>;
type ExportView = (container: HTMLElement, data: FeatureDataService, context: FeatureContext, signal: AbortSignal) => void;

export function pageTarget(hash: string) {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const section = params.get('section');
  const conversationId = params.get('conversation')?.trim();
  const query = params.get('q')?.trim();
  const role = params.get('role');
  const context: FeatureContext = {
    ...(conversationId ? { conversationId } : {}), ...(query ? { query } : {}),
    ...(role === 'user' || role === 'assistant' ? { role } : {}),
  };
  return { section: section && Object.hasOwn(titles, section) ? section as FeatureSection : 'settings' as const, context };
}

export function mountOptions(doc: Document, data: FeatureDataService, exportView: ExportView, signal: AbortSignal) {
  const win = doc.defaultView!;
  const root = doc.getElementById('feature-view')!;
  const title = doc.getElementById('section-title')!;
  const status = doc.getElementById('page-status')!;
  const links = [...doc.querySelectorAll<HTMLAnchorElement>('.sections a[data-section]')];
  let current = pageTarget(win.location.hash);
  let latest: TurnMapSettings | undefined;
  let showSettings: ReturnType<typeof mountSettings> | undefined;
  let view: AbortController | undefined;

  function url(section: FeatureSection) {
    const params = new URLSearchParams({ section });
    if (current.context.conversationId) params.set('conversation', current.context.conversationId);
    return '#' + params.toString();
  }

  function show() {
    view?.abort();
    view = new AbortController();
    const section = current.section;
    root.replaceChildren();
    showSettings = undefined;
    title.textContent = titles[section];
    doc.title = titles[section] + ' · TurnMap';
    for (const link of links) {
      const destination = link.dataset.section as FeatureSection;
      link.href = url(destination);
      if (destination === section) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    switch (section) {
      case 'settings':
        showSettings = mountSettings(root, data, view.signal);
        if (latest) showSettings(latest);
        break;
      case 'prompts': mountPrompts(root, data, view.signal); break;
      case 'data': mountData(root, data, current.context.conversationId, view.signal); break;
      case 'export': exportView(root, data, current.context, view.signal); break;
    }
  }
  function navigate() {
    const next = pageTarget(win.location.hash);
    // Search text is only kept for this options-page session. Preserve it
    // across sections without placing a conversation excerpt in a nav link.
    const sameConversation = next.context.conversationId === current.context.conversationId;
    current = { section: next.section, context: sameConversation ? { ...current.context, ...next.context } : next.context };
    win.history.replaceState(null, '', url(current.section));
    show();
  }
  signal.addEventListener('abort', () => view?.abort(), { once: true });
  if (signal.aborted) return;
  win.addEventListener('hashchange', navigate, { signal });
  // The launch fragment can contain a search query. Remove it from the
  // address bar after parsing, including when launched directly into export.
  win.history.replaceState(null, '', url(current.section));
  show();
  report(status, '');
  void (async () => {
    try {
      for await (const result of data.watchSettings(signal)) {
        if (signal.aborted) break;
        if (!result.ok) { report(status, problem(result.error), true); break; }
        latest = result.value;
        doc.documentElement.dataset.theme = latest.theme;
        showSettings?.(latest);
      }
    } catch { if (!signal.aborted) report(status, '无法读取设置，请刷新页面重试。', true); }
  })();
}
