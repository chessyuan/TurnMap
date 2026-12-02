import type { FeatureContext, FeatureSection, Result } from '../shared';
import { failure, OPEN_OPTIONS } from './protocol';

export async function requestOptions(section: FeatureSection, context: FeatureContext): Promise<Result<void>> {
  try {
    const result: Result<null> = await chrome.runtime.sendMessage({ channel: OPEN_OPTIONS, section, context });
    if (result && typeof result.ok === 'boolean') return result.ok ? { ok: true, value: undefined } : result;
  } catch { /* An extension reload can invalidate the originating tab. */ }
  return failure('UNAVAILABLE', '无法打开插件设置。');
}

/** The only destination allowed by the internal options request is our own page. */
export async function openFeaturePage(section: unknown, context: unknown, opener?: chrome.tabs.Tab, bindSource = true): Promise<Result<null>> {
  if (section !== 'settings' && section !== 'export' && section !== 'prompts' && section !== 'data') {
    return failure('INVALID_INPUT', '未知的设置分区。');
  }
  const hash = new URLSearchParams({ section });
  if (context && typeof context === 'object') {
    if ('conversationId' in context && typeof context.conversationId === 'string') hash.set('conversation', context.conversationId);
    if (section === 'export' && 'query' in context && typeof context.query === 'string' && context.query.trim()) {
      hash.set('q', context.query);
      if ('role' in context && (context.role === 'user' || context.role === 'assistant')) hash.set('role', context.role);
    }
  }
  try {
    const url = new URL(chrome.runtime.getURL('options.html'));
    // A tab in an installed web app cannot own a tab in a separate tools window.
    // Keep the originating tab explicitly across in-page navigation and reloads.
    if (bindSource && opener?.id !== undefined) url.searchParams.set('sourceTab', String(opener.id));
    url.hash = hash.toString();
    await chrome.windows.create({ url: url.href, type: 'popup', width: 560, height: 700, focused: true,
      ...(opener && { incognito: opener.incognito }) });
    return { ok: true, value: null };
  } catch { return failure('UNAVAILABLE', '无法打开插件设置。'); }
}
