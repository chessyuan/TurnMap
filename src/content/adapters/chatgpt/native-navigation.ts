import type { MessageRef, Result } from '../../../shared';
import { listenForScrollIntent, type Landing } from './anchor';
import { boundPage, conversationRoot, problem } from './page';
import { alignMessage, scrollContainer, visibleBounds, waitForLayout } from './scroll';
import type { TurnReader } from './turns';

// Keep route capability across a transient unmount, never the old DOM tree.
const recognized = new WeakMap<Document, { id: string; lastActive: number }>();
const idleMs = 60_000;

function supportsRoute(doc: Document, id: string) {
  let state = recognized.get(doc);
  if (state?.id === id) return true;
  const root = conversationRoot(doc);
  if (root?.getAttribute('data-chatgpt-conversation-selection-target') !== id ||
      !root.matches('[data-thread-find-target="conversation"]')) return false;
  if (!state) {
    const session = { id, lastActive: Date.now() };
    const invalidate = () => { session.lastActive = -Infinity; };
    for (const event of ['visibilitychange', 'freeze', 'resume']) doc.addEventListener(event, invalidate);
    state = session;
    recognized.set(doc, state);
  } else {
    state.id = id;
    state.lastActive = Date.now();
  }
  return true;
}

/** The ChatGPT conversation route consumes messageId after its own turn list finishes scrollToKey. */
export function nativeMessageLink(doc: Document, target: MessageRef): string | null {
  if (!boundPage(doc, target.conversationId).ok || !supportsRoute(doc, target.conversationId)) return null;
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
    const route = recognized.get(doc);
    const resumed = !route || Date.now() - route.lastActive >= idleMs;
    const find = (root = conversationRoot(doc)) => root && reader.find(root, target.messageId, target.headingId);
    const root = conversationRoot(doc);
    const before = !target.headingId || resumed ? find(root) : null;
    const scroller = root && scrollContainer(doc, before ?? root);
    const offset = scroller?.scrollTop;
    const extent = scroller?.scrollHeight;
    // Do not replay browser navigation on a dormant tab for an already mounted
    // message. Re-read the current ID and first line after moving the live viewport.
    if (before && scroller && !new URL(doc.location.href).searchParams.has('messageId')) {
      const visible = startsOnScreen(doc, before);
      if (visible || newlyAppended || resumed) {
        if (!visible) alignMessage(doc, before, scroller);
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
    } else {
      // A suspended router can have the right URL without having handled it.
      // Re-deliver the explicit click without taking ownership of an existing link.
      view.dispatchEvent(new view.PopStateEvent('popstate', { state: origin }));
    }
    // Some routers reset the thread during popstate. Correct it before paint
    // using the same live ID, or leave a completely empty placeholder in place.
    if (scroller && offset && scroller.scrollTop === 0 && boundPage(doc, target.conversationId, active).ok) {
      if (before && before === find() && !startsOnScreen(doc, before)) {
        withdraw();
        if (!active.aborted && before === find()) {
          alignMessage(doc, before, scroller);
          if (before === find() && startsOnScreen(doc, before)) return landed(before);
        }
      } else if (!before && root && root === conversationRoot(doc) && scroller.scrollHeight === extent &&
          !root.querySelector('[data-message-id],[data-chatgpt-search-message-ids]')) {
        scroller.scrollTop = offset;
      }
    }
    const started = Date.now();
    while (Date.now() < deadline) {
      const page = boundPage(doc, target.conversationId, active);
      if (!page.ok) return page;
      const pending = new URL(doc.location.href).searchParams.get('messageId');
      if (pending !== null && pending !== target.messageId) return { ok: false, error: problem('ABORTED') };
      // Unrelated scroll events (streaming, restoration) do not prove progress
      // toward this ID and must not keep the local fallback waiting indefinitely.
      const elapsed = Date.now() - started;
      if (pending === null || elapsed >= 320) {
        const element = find();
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
        if (element && startsOnScreen(doc, element)) {
          if (route && pending === null) route.lastActive = Date.now();
          return landed(element);
        }
        // The page can bring a long answer into view in two steps, first the
        // middle and then the first line. Only this target gets the extra time.
        const partial = pending === null && element && visibleBounds(doc, element);
        const limit = element ? (partial ? 1200 : 320) : (pending === null ? 1000 : 1600);
        if (elapsed >= limit) break;
      }
      await waitForLayout(view, 80, active, navigation);
    }
    if (route) route.lastActive = -Infinity;
    return { ok: false, error: problem('NOT_RENDERED') };
  } catch {
    return { ok: false, error: problem('ADAPTER_UNAVAILABLE') };
  } finally {
    active.removeEventListener('abort', withdraw);
    withdraw();
    inputs.abort();
  }
}
