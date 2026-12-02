import type { MessageRef, Result } from '../../../shared';
import { boundPage, conversationRoot, problem } from './page';
import { scrollContainer, visibleBounds } from './scroll';
import { IndexedScroll } from './seek';
import { findTurnShell, TurnReader, type NodeOwners } from './turns';

export type ReadMessageOrder = (id: string, signal?: AbortSignal) => Promise<Result<readonly string[]>>;
const notRendered = (): Result<void> => ({ ok: false, error: problem('NOT_RENDERED') });

function pause(view: Window, ms: number, signal?: AbortSignal) {
  return new Promise<void>(resolve => {
    const timer = view.setTimeout(finish, ms);
    function finish() {
      view.clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    }
    signal?.addEventListener('abort', finish, { once: true });
    if (signal?.aborted) finish();
  });
}

export async function revealMessage(doc: Document, target: MessageRef, owners: NodeOwners, signal?: AbortSignal,
  readOrder?: ReadMessageOrder): Promise<Result<void>> {
  const page = boundPage(doc, target?.conversationId, signal);
  if (!page.ok) return page;
  if (typeof target.messageId !== 'string' || !target.messageId.trim() ||
      target.headingId !== undefined && (typeof target.headingId !== 'string' || !target.headingId.trim())) {
    return { ok: false, error: problem('INVALID_INPUT') };
  }
  const view = doc.defaultView!;
  const reader = new TurnReader(target.conversationId, owners);
  const deadline = Date.now() + 15_000;
  let seeker: IndexedScroll | undefined;
  let orderRequest: AbortController | undefined;
  let order: Result<readonly string[]> | undefined;
  let aim: { element: Element; scroller: Element; top: number; scrollTop: number; at: number } | undefined;
  let shell: Element | undefined;
  let shellAt = 0;
  let lastMove = Date.now();
  let origin: { scroller: Element; top: number } | undefined;
  let reached = false;
  let userInputAt: number | undefined;
  const center = { block: 'center', inline: 'nearest', behavior: 'instant' } as const;
  const remember = (scroller: Element) => { origin ??= { scroller, top: scroller.scrollTop }; };
  const onInput = (event: Event) => { if (event.isTrusted) userInputAt = Date.now(); };
  const onKey = (event: KeyboardEvent) => {
    if (['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' '].includes(event.key)) onInput(event);
  };
  doc.addEventListener('wheel', onInput, { capture: true, passive: true });
  doc.addEventListener('touchmove', onInput, { capture: true, passive: true });
  doc.addEventListener('keydown', onKey, true);
  try {
    while (Date.now() < deadline) {
      const active = boundPage(doc, target.conversationId, signal);
      if (!active.ok) return active;
      const root = conversationRoot(doc);
      if (!root) return { ok: false, error: problem('ADAPTER_UNAVAILABLE') };
      const exact = reader.find(root, target.messageId, target.headingId);
      const now = Date.now();
      if (exact) {
        if (aim && visibleBounds(doc, exact)) {
          reached = true;
          return { ok: true, value: undefined };
        }
        const top = exact.getBoundingClientRect().top;
        const scroller = scrollContainer(doc, exact);
        if (aim?.element === exact && aim.scroller === scroller) {
          const scrollDelta = scroller.scrollTop - aim.scrollTop;
          // A moved viewport with an unchanged content offset is an independent scroll.
          // Correct layout shifts, but leave a reader who has already moved on in place.
          if ((userInputAt !== undefined && userInputAt >= aim.at) ||
              (Math.abs(scrollDelta) > 1 && Math.abs(top - aim.top + scrollDelta) <= 1)) {
            userInputAt = now;
            return { ok: false, error: problem('ABORTED') };
          }
        }
        if (aim?.element !== exact || aim.scroller !== scroller || Math.abs(top - aim.top) > 1) {
          remember(scroller);
          exact.scrollIntoView(center);
          aim = { element: exact, scroller, top: exact.getBoundingClientRect().top, scrollTop: scroller.scrollTop, at: now };
        } else if (now - aim.at >= 400) return notRendered();
        await pause(view, 64, signal);
        continue;
      }
      const parent = target.headingId ? reader.find(root, target.messageId) : undefined;
      // A fully rendered message may have been edited. Only its exact heading can complete a jump.
      if (parent && !readOrder && !shell) return notRendered();
      const hint = parent ?? findTurnShell(root, target);
      if (hint && (hint !== shell || now - shellAt < (readOrder ? 4000 : 5000))) {
        if (hint !== shell) {
          remember(scrollContainer(doc, hint));
          hint.scrollIntoView(center);
          shell = hint;
          shellAt = now;
        }
      } else if (parent) {
        return notRendered();
      } else if (readOrder && !seeker) {
        if (order) {
          if (!order.ok) return order;
          seeker = new IndexedScroll(order.value, target.messageId);
          lastMove = now;
          continue;
        }
        // Keep watching the route, deadline and DOM even if the worker is slow to wake.
        if (!orderRequest) {
          orderRequest = new AbortController();
          void readOrder(target.conversationId, orderRequest.signal).then(
            result => { order = result; },
            () => { order = { ok: false, error: problem('UNAVAILABLE') }; },
          );
        }
      } else if (seeker) {
        if (userInputAt !== undefined) {
          // A real wheel event can be the site's mount trigger. Give it time to render
          // without issuing more estimated scrolls after the user took control.
          if (now - userInputAt > 1200) return { ok: false, error: problem('ABORTED') };
          await pause(view, 100, signal);
          continue;
        }
        const move = seeker.next(doc, root, target.conversationId);
        if (move) {
          remember(move.scroller);
          move.scroller.scrollTo({ top: move.top, behavior: 'instant' });
          lastMove = now;
        } else if (now - lastMove >= 5000) return notRendered();
      } else if (!aim || now - aim.at > 1800) {
        return notRendered();
      }
      await pause(view, 100, signal);
    }
    const active = boundPage(doc, target.conversationId, signal);
    return active.ok ? notRendered() : active;
  } catch {
    return { ok: false, error: problem('ADAPTER_UNAVAILABLE') };
  } finally {
    orderRequest?.abort();
    doc.removeEventListener('wheel', onInput, true);
    doc.removeEventListener('touchmove', onInput, true);
    doc.removeEventListener('keydown', onKey, true);
    if (!reached && userInputAt === undefined && origin?.scroller.isConnected && boundPage(doc, target.conversationId, signal).ok) {
      origin.scroller.scrollTo({ top: origin.top, behavior: 'instant' });
    }
  }
}
