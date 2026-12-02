import type { Result } from '../../../shared';
import { boundPage, conversationRoot } from './page';
import { scrollContainer, visibleBounds } from './scroll';

export interface Landing { element: Element; scroller: Element; top: number }

export function listenForScrollIntent(doc: Document, onInput: (event: Event) => void, signal: AbortSignal) {
  const options = { capture: true, passive: true, signal };
  for (const type of ['wheel', 'touchmove', 'pointerdown']) doc.addEventListener(type, onInput, options);
  doc.addEventListener('keydown', event => {
    if (['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' ', 'Escape', 'Tab'].includes(event.key)) onInput(event);
  }, options);
}

/** Keep the verified message at its landing position across asynchronous layout and virtual-list remounts. */
export function holdLanding(doc: Document, id: string, initial: Landing, signal: AbortSignal, stop: () => void,
  find: () => Element | undefined, seek: () => Promise<Result<Landing>>) {
  const view = doc.defaultView!;
  let landing = initial;
  let identityOwner: Element;
  let lastScroll: number;
  let lastExtent: number;
  let previousLayout: { scroll: number; at: number } | undefined;
  let checkIdentity = false;
  let frame = 0;
  let seeking = false;
  let movement: IntersectionObserver | undefined;
  const resize = new view.ResizeObserver(schedule);
  const mutations = new view.MutationObserver(records => {
    checkIdentity ||= records.some(r => identityOwner.contains(r.target) ||
      (r.type === 'attributes' && r.target.contains(identityOwner)));
    schedule();
  });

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
  function watch(next: Landing) {
    if (landing.scroller !== next.scroller) previousLayout = undefined;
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
    if (!boundPage(doc, id, signal).ok) stop();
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
      if (Math.abs(scrollDelta) > 1) previousLayout = { scroll: previousScroll, at: view.performance.now() };
      checkIdentity = false;
      return;
    }
    if (exact && scrollContainer(doc, exact) === scroller) {
      const drift = exact.getBoundingClientRect().top - top;
      if (Math.abs(drift) > 1) {
        const scrollOnly = exact === element && sameExtent && Math.abs(drift + scrollDelta) <= 1;
        if (scrollOnly) {
          // A host can replay its pre-layout offset after the browser or TurnMap compensated.
          // Accept one matching echo. An unrelated scrollbar or navigation takes ownership.
          if (!previousLayout || view.performance.now() - previousLayout.at > 1500 ||
              Math.abs(scroller.scrollTop - previousLayout.scroll) > 1) { stop(); return; }
          previousLayout = undefined;
        } else {
          previousLayout = { scroll: previousScroll, at: view.performance.now() };
        }
        scroller.scrollTo({ top: scroller.scrollTop + drift, behavior: 'instant' });
      }
      const correctedTop = exact.getBoundingClientRect().top;
      if (Math.abs(correctedTop - top) <= 1 && visibleBounds(doc, exact)) {
        lastScroll = scroller.scrollTop;
        checkIdentity = false;
        if (exact !== element) { disconnect(); watch({ element: exact, scroller, top }); }
        return;
      }
    }
    disconnect();
    seeking = true;
    // Use the same exact-ID/shell/index path even if the host recycled the selected DOM node.
    void seek().then(result => {
      if (signal.aborted) return;
      if (result.ok) watch(result.value);
      else stop();
    }, stop);
  }
  listenForScrollIntent(doc, event => { if (event.isTrusted) stop(); }, signal);
  doc.addEventListener('scroll', event => {
    if (event.target === landing.scroller || event.target === doc) schedule();
  }, { capture: true, passive: true, signal });
  view.addEventListener('pagehide', stop, { signal });
  view.addEventListener('popstate', checkRoute, { signal });
  (view as Window & { navigation?: EventTarget }).navigation?.addEventListener('currententrychange', checkRoute, { signal });
  signal.addEventListener('abort', disconnect, { once: true });
  watch(initial);
}
