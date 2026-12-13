import type { MessageRef, Result } from '../../../shared';
import { listenForScrollIntent, type Landing } from './anchor';
import { activePage, boundPage, problem } from './page';
import { alignMessage, scrollContainer, visibleBounds, waitForLayout } from './scroll';
import type { TurnReader } from './turns';

const recognized = new WeakMap<Document, { id: string; root: Element }>();

function transcript(doc: Document, id: string) {
  const prior = recognized.get(doc);
  if (prior?.id === id && prior.root.isConnected &&
      prior.root.getAttribute('data-chatgpt-conversation-selection-target') === id && activePage(prior.root)) return prior.root;
  const selector = '[data-thread-find-target="conversation"][data-chatgpt-conversation-selection-target="' + CSS.escape(id) + '"]';
  const root = Array.from(doc.querySelectorAll(selector)).find(activePage);
  if (root) recognized.set(doc, { id, root });
  return root;
}

/** The ChatGPT conversation route consumes messageId after its own turn list finishes scrollToKey. */
export function nativeMessageLink(doc: Document, target: MessageRef): string | null {
  if (!boundPage(doc, target.conversationId).ok ||
      (!transcript(doc, target.conversationId) && recognized.get(doc)?.id !== target.conversationId)) return null;
  const url = new URL(doc.location.href);
  for (const name of ['message', 'historySearchQuery', 'selectedTextQuery', 'selectedTextOccurrence']) url.searchParams.delete(name);
  url.searchParams.set('messageId', target.messageId);
  return url.href;
}

interface RouteState {
  key?: string;
  idx?: number;
  usr?: { chatGptSearchNavigation?: { key: string; messageId: string } };
}

function notifyRouter(view: Window & typeof globalThis, url: URL, state: unknown = view.history.state) {
  // React Router reads the browser location on popstate. Keep this entry, its state, and the open composer.
  view.history.replaceState(state, '', url);
  view.dispatchEvent(new view.PopStateEvent('popstate', { state }));
}

/** A clipped or covered first line is not a successful landing, even after the URL was consumed. */
export function startsOnScreen(doc: Document, element: Element) {
  const visible = visibleBounds(doc, element);
  if (!visible) return false;
  const rect = element.getBoundingClientRect();
  if (rect.top < visible.top - 2) return false;
  const scroller = scrollContainer(doc, element);
  const frame = scroller === doc.scrollingElement ? null : visibleBounds(doc, scroller);
  const top = frame?.top ?? 0;
  const height = (frame?.bottom ?? doc.defaultView!.innerHeight) - top;
  if (visible.bottom - visible.top < Math.min(rect.height, height, 24) - 1) return false;
  const hit = doc.elementFromPoint((visible.left + visible.right) / 2, visible.top + Math.min(8, (visible.bottom - visible.top) / 2));
  return !!hit && (element.contains(hit) || hit.contains(element));
}

export async function followNativeLink(doc: Document, target: MessageRef, href: string, reader: TurnReader,
  signal: AbortSignal, newlyAppended: boolean, deadline: number): Promise<Result<Landing>> {
  const view = doc.defaultView!;
  const url = new URL(href);
  const inputs = new AbortController();
  const active = AbortSignal.any([signal, inputs.signal]);
  listenForScrollIntent(doc, event => { if (event.isTrusted) inputs.abort(); }, active);
  const origin: RouteState | null = view.history.state;
  const navigation = (view as Window & { navigation?: EventTarget }).navigation;
  let consumed: RouteState | null | undefined;
  let sent = false;
  let adjusted = false;
  function landed(element: Element): Result<Landing> {
    return { ok: true, value: { element, scroller: scrollContainer(doc, element), top: element.getBoundingClientRect().top } };
  }
  function withdraw() {
    // A later click may already own the same URL. Withdraw synchronously during cancellation.
    if (!sent) return;
    sent = false;
    const clean = new URL(doc.location.href);
    if (clean.pathname !== url.pathname) return;
    const pending = clean.searchParams.get('messageId');
    try {
      if (pending === target.messageId) {
        clean.searchParams.delete('messageId');
        notifyRouter(view, clean);
        return;
      }
      // After consumption the site keeps the request in its router location. A new
      // virtual list would execute it again, even minutes after the reader moved on.
      const state: RouteState | null = consumed === undefined ? view.history.state : consumed;
      const marker = state?.usr?.chatGptSearchNavigation;
      if (pending !== null || clean.searchParams.has('message') || !state?.usr || !marker ||
          marker.messageId !== target.messageId || marker.key !== (origin?.key || 'default') ||
          state.idx !== origin?.idx) return;
      // Retire it in the isolated world's cached object as well as the history
      // entry and the mounted router. A cancelled next click can reuse this object.
      delete state.usr.chatGptSearchNavigation;
      notifyRouter(view, clean, state);
    } catch { /* The document may have navigated away. */ }
  }
  active.addEventListener('abort', withdraw, { once: true });
  try {
    const start = boundPage(doc, target.conversationId, active);
    if (!start.ok) return start;
    // A sent bubble can be visible before the site's message route knows its ID.
    // The caller holds and verifies the mounted prompt across layout frames.
    if (!target.headingId && !new URL(doc.location.href).searchParams.has('messageId')) {
      const find = () => {
        const root = transcript(doc, target.conversationId);
        return root && reader.find(root, target.messageId);
      };
      const before = find();
      const visible = before && startsOnScreen(doc, before);
      if (before && (visible || newlyAppended)) {
        if (!visible) alignMessage(doc, before, scrollContainer(doc, before));
        if (before === find() && startsOnScreen(doc, before)) return landed(before);
      }
    }
    if (doc.location.href !== url.href) {
      sent = true;
      // Read at replaceState time. Once the page has read its new location,
      // Chromium's isolated world can still see the previous history.state.
      navigation?.addEventListener('currententrychange', () => {
        if (!sent || doc.location.pathname !== url.pathname) return;
        if (!new URL(doc.location.href).searchParams.has('messageId')) consumed = view.history.state;
      }, { capture: true, signal: active });
      notifyRouter(view, url);
    }
    let progress = Date.now();
    doc.addEventListener('scroll', event => {
      const root = transcript(doc, target.conversationId);
      if (event.target === doc || root && event.target instanceof Element && event.target.contains(root)) progress = Date.now();
    }, { capture: true, passive: true, signal: active });
    while (Date.now() < deadline) {
      const page = boundPage(doc, target.conversationId, active);
      if (!page.ok) return page;
      const pending = new URL(doc.location.href).searchParams.get('messageId');
      if (pending !== null && pending !== target.messageId) return { ok: false, error: problem('ABORTED') };
      // Let the site own the first scroll. A stalled route may leave the URL intact, or
      // consume it before the virtual list has found the message. Leave time for one local seek.
      const idle = Date.now() - progress;
      if (pending === null || idle >= 2200) {
        const root = transcript(doc, target.conversationId);
        const element = root && reader.find(root, target.messageId, target.headingId);
        if (pending === null && element && !adjusted) {
          // Once the site consumes the ID, fix a covered first line before the next paint.
          // A target still offscreen may be in the middle of a native virtual-list jump.
          const bounds = visibleBounds(doc, element);
          if (target.headingId || (bounds && element.getBoundingClientRect().top >= bounds.top - 2 && !startsOnScreen(doc, element))) {
            adjusted = true;
            const scroller = scrollContainer(doc, element);
            const frame = scroller === doc.scrollingElement ? null : visibleBounds(doc, scroller);
            const top = frame?.top ?? 0;
            const height = (frame?.bottom ?? view.innerHeight) - top;
            scroller.scrollTo({ top: scroller.scrollTop + element.getBoundingClientRect().top - top - Math.min(96, height / 4),
              behavior: 'instant' });
          }
        }
        if (element && startsOnScreen(doc, element)) return landed(element);
        if (idle >= (pending === null ? 1200 : element ? 2200 : 5000)) break;
      }
      await waitForLayout(view, 80, active, navigation);
    }
    return { ok: false, error: problem('NOT_RENDERED') };
  } catch {
    return { ok: false, error: problem('ADAPTER_UNAVAILABLE') };
  } finally {
    active.removeEventListener('abort', withdraw);
    withdraw();
    inputs.abort();
  }
}
