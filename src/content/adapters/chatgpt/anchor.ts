import type { Result } from '../../../shared';
import { boundPage, conversationRoot } from './page';
import { type ScrollAttempts, scrollContainer, visibleBounds } from './scroll';

export interface Landing { element: Element; scroller: Element; top: number }

const restoreWindowMs = 1500;
const legacyHydrationMs = 4000;

export function listenForScrollIntent(doc: Document, onInput: (event: Event) => void, signal: AbortSignal) {
  const options = { capture: true, passive: true, signal };
  for (const type of ['wheel', 'touchstart', 'touchmove', 'pointerdown']) doc.addEventListener(type, onInput, options);
  doc.addEventListener('keydown', event => {
    if (['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' ', 'Escape', 'Tab', 'F3'].includes(event.key) ||
        (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') onInput(event);
  }, options);
}

/** Keep the verified message at its landing position across asynchronous layout and virtual-list remounts. */
export function holdLanding(doc: Document, id: string, initial: Landing, signal: AbortSignal, stop: () => void,
  find: () => Element | undefined, attempts: ScrollAttempts, seek?: (deadline: number) => Promise<Result<Landing>>) {
  const view = doc.defaultView!;
  const arrived = view.performance.now();
  // A remount must not renew the hold. Only the older, non-native layout needs
  // extra time for its initial placeholder and CSS measurements to settle.
  const duration = seek ? legacyHydrationMs : restoreWindowMs;
  const expires = Date.now() + duration;
  let restored = false;
  let landing = initial;
  let identityOwner: Element;
  let lastScroll: number;
  let lastExtent: number;
  let previousLayouts: { scroll: number; at: number }[] = [];
  let checkIdentity = false;
  let frame = 0;
  let seeking = false;
  let recoveries = 0;
  let movement: IntersectionObserver | undefined;
  const resize = new view.ResizeObserver(checkBeforePaint);
  const mutations = new view.MutationObserver(records => {
    checkIdentity ||= records.some(r => identityOwner.contains(r.target) ||
      (r.type === 'attributes' && r.target.contains(identityOwner)));
    // Compensate for content above the landing in the same render. A later animation
    // frame would show the old offset for a frame on every streamed paragraph.
    if (!landing.element.isConnected || records.some(r =>
      r.target.compareDocumentPosition(landing.element) & Node.DOCUMENT_POSITION_FOLLOWING)) checkBeforePaint();
    else schedule();
  });

  function checkBeforePaint() {
    if (signal.aborted || seeking) return;
    if (frame) view.cancelAnimationFrame(frame);
    check();
  }
  function schedule() {
    if (!signal.aborted && !seeking && !frame) frame = view.requestAnimationFrame(check);
  }
  function disconnect() {
    mutations.disconnect();
    resize.disconnect();
    movement?.disconnect();
    view.cancelAnimationFrame(frame);
    frame = 0;
  }
  function rememberOffset(scroll: number) {
    const at = view.performance.now();
    previousLayouts = previousLayouts.filter(layout => at - layout.at <= restoreWindowMs && Math.abs(layout.scroll - scroll) > 1);
    previousLayouts.push({ scroll, at });
  }
  function watch(next: Landing) {
    if (landing.scroller !== next.scroller) previousLayouts = [];
    landing = next;
    lastScroll = next.scroller.scrollTop;
    lastExtent = next.scroller.scrollHeight;
    identityOwner = next.element.closest('[data-message-id],[data-chatgpt-search-message-ids]') ?? next.element;
    checkIdentity = false;
    seeking = false;
    mutations.observe(conversationRoot(doc) ?? doc.documentElement, { childList: true, characterData: true, attributes: true, subtree: true });
    // A fixed-height scroller does not resize when the flow inside it grows.
    for (let el: Element | null = next.element; el; el = el.parentElement) resize.observe(el);
    const box = next.element.getBoundingClientRect();
    const above = Math.max(0, Math.floor(box.top));
    const below = Math.max(0, Math.floor(view.innerHeight - box.bottom));
    movement = new view.IntersectionObserver(schedule, { rootMargin: `-${above}px 0px -${below}px 0px`, threshold: [0, 1] });
    movement.observe(next.element);
    schedule();
  }
  function checkRoute() {
    if (Date.now() >= expires || view.performance.now() - arrived >= duration || !boundPage(doc, id, signal).ok) stop();
  }
  function check() {
    frame = 0;
    checkRoute();
    if (signal.aborted) return;
    const { element, scroller, top } = landing;
    const rect = element.getBoundingClientRect();
    const previousScroll = lastScroll;
    const scrollDelta = scroller.scrollTop - previousScroll;
    const sameExtent = scroller.scrollHeight === lastExtent;
    lastScroll = scroller.scrollTop;
    lastExtent = scroller.scrollHeight;
    const inPlace = element.isConnected && rect.height > 0 && Math.abs(rect.top - top) <= 1 && visibleBounds(doc, element);
    const exact = inPlace && !checkIdentity ? element : find();
    if (inPlace && exact === element) {
      if (Math.abs(scrollDelta) > 1) rememberOffset(previousScroll);
      checkIdentity = false;
      return;
    }
    if (exact && scrollContainer(doc, exact) === scroller) {
      const drift = exact.getBoundingClientRect().top - top;
      if (Math.abs(drift) > 1) {
        const scrollOnly = exact === element && sameExtent && Math.abs(drift + scrollDelta) <= 1;
        if (scrollOnly) {
          // A single host render can restore an offset from several measurements ago.
          const now = view.performance.now();
          const index = previousLayouts.findIndex(layout => now - layout.at <= restoreWindowMs && Math.abs(lastScroll - layout.scroll) <= 1);
          if (index >= 0) previousLayouts.splice(index, 1);
          // A superseded native route can still finish a queued scroll. Only
          // undo a single early loss, never compete with the site's scrolling.
          else if (!seek && !restored && !visibleBounds(doc, exact)) {
            restored = true;
          } else { stop(); return; }
        } else {
          rememberOffset(previousScroll);
        }
        const destination = scroller.scrollTop + drift;
        if (!attempts.allow(scroller, destination, true)) { stop(); return; }
        scroller.scrollTo({ top: destination, behavior: 'instant' });
      }
      const correctedTop = exact.getBoundingClientRect().top;
      if (Math.abs(correctedTop - top) <= 1 && visibleBounds(doc, exact)) {
        lastScroll = scroller.scrollTop;
        checkIdentity = false;
        if (exact !== element) { disconnect(); watch({ element: exact, scroller, top }); }
        return;
      }
    }
    // A native list owns its virtual window. Only compensate a measured shift of
    // the exact target. Never start a second search when that window disappears.
    if (!seek) return;
    disconnect();
    if (++recoveries > 2) { stop(); return; }
    seeking = true;
    // Use the same exact-ID/shell/index path even if the host recycled the selected DOM node.
    void seek(expires).then(result => {
      if (signal.aborted) return;
      if (result.ok) watch(result.value);
      else stop();
    }, stop);
  }
  listenForScrollIntent(doc, event => { if (event.isTrusted) stop(); }, signal);
  doc.addEventListener('scroll', event => {
    if (event.target === landing.scroller || event.target === doc) checkBeforePaint();
  }, { capture: true, passive: true, signal });
  view.addEventListener('popstate', stop, { signal });
  (view as Window & { navigation?: EventTarget }).navigation?.addEventListener('currententrychange', checkRoute, { signal });
  const deadline = view.setTimeout(stop, duration);
  signal.addEventListener('abort', () => { view.clearTimeout(deadline); disconnect(); }, { once: true });
  watch(initial);
}
