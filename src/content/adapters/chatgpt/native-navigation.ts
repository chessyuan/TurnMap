import type { MessageRef, Result } from '../../../shared';
import { listenForScrollIntent } from './anchor';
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

function notifyRouter(view: Window & typeof globalThis, url: URL) {
  // React Router reads the browser location on popstate. Keep this entry, its state, and the open composer.
  const state: unknown = view.history.state;
  view.history.replaceState(state, '', url);
  view.dispatchEvent(new view.PopStateEvent('popstate', { state }));
}

function readingStartVisible(doc: Document, element: Element) {
  const visible = visibleBounds(doc, element);
  if (!visible) return false;
  const rect = element.getBoundingClientRect();
  const scroller = scrollContainer(doc, element);
  const frame = scroller === doc.scrollingElement ? null : visibleBounds(doc, scroller);
  const top = frame?.top ?? 0;
  const height = (frame?.bottom ?? doc.defaultView!.innerHeight) - top;
  return visible.bottom - visible.top >= Math.min(rect.height, height, 24) - 1 &&
    (rect.height <= height || rect.top >= top - 2);
}

export async function followNativeLink(doc: Document, target: MessageRef, href: string, reader: TurnReader,
  signal: AbortSignal, newlyAppended = false): Promise<Result<void>> {
  const view = doc.defaultView!;
  const url = new URL(href);
  const inputs = new AbortController();
  const active = AbortSignal.any([signal, inputs.signal]);
  listenForScrollIntent(doc, event => { if (event.isTrusted) inputs.abort(); }, active);
  let sent = false;
  let headingAligned = false;
  let seen: Element | undefined;
  function withdraw() {
    // A later click may already own the same URL. Withdraw synchronously during cancellation.
    if (!sent) return;
    sent = false;
    const clean = new URL(doc.location.href);
    if (clean.pathname !== url.pathname || clean.searchParams.get('messageId') !== target.messageId) return;
    clean.searchParams.delete('messageId');
    try { notifyRouter(view, clean); } catch { /* The document may have navigated away. */ }
  }
  active.addEventListener('abort', withdraw, { once: true });
  try {
    const start = boundPage(doc, target.conversationId, active);
    if (!start.ok) return start;
    // A sent bubble can be visible before the site's message route knows its ID.
    // Confirm the exact mounted prompt across layout frames without starting a route.
    if (!target.headingId && !new URL(doc.location.href).searchParams.has('messageId')) {
      const find = () => {
        const root = transcript(doc, target.conversationId);
        return root && reader.find(root, target.messageId);
      };
      const startsOnScreen = (element: Element) => {
        const bounds = visibleBounds(doc, element);
        if (!bounds || element.getBoundingClientRect().top < bounds.top - 2 || !readingStartVisible(doc, element)) return false;
        const hit = doc.elementFromPoint((bounds.left + bounds.right) / 2, bounds.top + Math.min(8, (bounds.bottom - bounds.top) / 2));
        return !!hit && (element.contains(hit) || hit.contains(element));
      };
      const before = find();
      const visible = before && startsOnScreen(before);
      if (before && (visible || newlyAppended)) {
        if (!visible) alignMessage(doc, before, scrollContainer(doc, before));
        await waitForLayout(view, 24, active);
        const current = boundPage(doc, target.conversationId, active);
        if (!current.ok) return current;
        if (before === find() && startsOnScreen(before)) return { ok: true, value: undefined };
      }
    }
    if (doc.location.href !== url.href) {
      sent = true;
      notifyRouter(view, url);
    }
    const until = Date.now() + 15_000;
    while (Date.now() < until) {
      const page = boundPage(doc, target.conversationId, active);
      if (!page.ok) return page;
      const pending = new URL(doc.location.href).searchParams.get('messageId');
      if (pending !== null && pending !== target.messageId) return { ok: false, error: problem('ABORTED') };
      // A mounted prompt can be a placeholder several screens away. Wait for the site's acknowledgement.
      if (pending === null) {
        sent = false;
        const root = transcript(doc, target.conversationId);
        const element = root && reader.find(root, target.messageId, target.headingId);
        if (element && target.headingId && !headingAligned) {
          headingAligned = true;
          const scroller = scrollContainer(doc, element);
          const frame = scroller === doc.scrollingElement ? null : visibleBounds(doc, scroller);
          const top = frame?.top ?? 0;
          const height = (frame?.bottom ?? view.innerHeight) - top;
          scroller.scrollTo({ top: scroller.scrollTop + element.getBoundingClientRect().top - top - Math.min(96, height / 4),
            behavior: 'instant' });
        }
        if (element && readingStartVisible(doc, element)) {
          if (seen === element) return { ok: true, value: undefined };
          seen = element;
        } else seen = undefined;
      }
      await waitForLayout(view, 80, active);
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
