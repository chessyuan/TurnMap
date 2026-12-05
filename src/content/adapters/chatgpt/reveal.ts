import type { MessageRef, Result } from '../../../shared';
import { holdLanding, listenForScrollIntent, type Landing } from './anchor';
import { followNativeLink, nativeMessageLink } from './native-navigation';
import { boundPage, conversationRoot, problem } from './page';
import { ScrollAttempts, scrollContainer, visibleBounds, waitForLayout } from './scroll';
import { IndexedScroll } from './seek';
import { findTurnShell, TurnReader, type NodeOwners } from './turns';

export type ReadMessageOrder = (id: string, signal: AbortSignal, messageId: string) => Promise<Result<readonly string[]>>;
const notRendered = (): Result<never> => ({ ok: false, error: problem('NOT_RENDERED') });
const activeJumps = new WeakMap<Document, () => void>();
const center = { block: 'center', inline: 'nearest', behavior: 'instant' } as const;

export function cancelJump(doc: Document) { activeJumps.get(doc)?.(); }

function alignMessage(doc: Document, element: Element, scroller: Element) {
  const bounds = scroller === doc.scrollingElement || scroller === doc.documentElement ? null : visibleBounds(doc, scroller);
  const top = bounds?.top ?? 0;
  const height = (bounds?.bottom ?? doc.defaultView!.innerHeight) - top;
  if (element.getBoundingClientRect().height <= height) { element.scrollIntoView(center); return; }
  // Put the first line of an oversized turn in reading space below the sticky chat header.
  element.scrollIntoView({ ...center, block: 'start' });
  const offset = element.getBoundingClientRect().top - top - Math.min(96, height / 4);
  if (offset < -1) scroller.scrollTo({ top: scroller.scrollTop + offset, behavior: 'instant' });
}

export async function revealMessage(doc: Document, target: MessageRef, owners: NodeOwners, signal?: AbortSignal,
  readOrder?: ReadMessageOrder, newlyAppended = false): Promise<Result<void>> {
  const page = boundPage(doc, target?.conversationId, signal);
  if (!page.ok) return page;
  if (typeof target.messageId !== 'string' || !target.messageId.trim() ||
      target.headingId !== undefined && (typeof target.headingId !== 'string' || !target.headingId.trim())) {
    return { ok: false, error: problem('INVALID_INPUT') };
  }
  cancelJump(doc);
  const life = new AbortController();
  const stop = () => {
    life.abort();
    if (activeJumps.get(doc) === stop) activeJumps.delete(doc);
  };
  activeJumps.set(doc, stop);
  signal?.addEventListener('abort', stop, { once: true, signal: life.signal });
  const reader = new TurnReader(target.conversationId, owners);
  const href = nativeMessageLink(doc, target);
  if (href) {
    try { return await followNativeLink(doc, target, href, reader, life.signal, newlyAppended); }
    finally { stop(); }
  }
  const attempts = new ScrollAttempts();
  const seek = (recovering = false) => seekMessage(doc, target, reader, life.signal, readOrder, recovering, attempts);
  const first = await seek();
  if (!first.ok) { stop(); return first; }
  if (life.signal.aborted) return { ok: false, error: problem('ABORTED') };
  const find = () => {
    const root = conversationRoot(doc);
    return root ? reader.find(root, target.messageId, target.headingId) : undefined;
  };
  holdLanding(doc, target.conversationId, first.value, life.signal, stop, find, () => seek(true), attempts);
  return { ok: true, value: undefined };
}

async function seekMessage(doc: Document, target: MessageRef, reader: TurnReader, signal: AbortSignal,
  readOrder: ReadMessageOrder | undefined, recovering: boolean, attempts: ScrollAttempts): Promise<Result<Landing>> {
  const view = doc.defaultView!;
  const started = Date.now();
  const deadline = started + 15_000;
  let seeker: IndexedScroll | undefined;
  let orderRequest: AbortController | undefined;
  let order: Result<readonly string[]> | undefined;
  let aim: (Landing & { scrollTop: number; extent: number; at: number }) | undefined;
  let shell: Element | undefined;
  let shellAt = 0;
  let lastMove = Date.now();
  let origin: { scroller: Element; top: number } | undefined;
  let reached = false;
  let userInputAt: number | undefined;
  let inputAfterAim = false;
  const remember = (scroller: Element) => { origin ??= { scroller, top: scroller.scrollTop }; };
  const inputs = new AbortController();
  listenForScrollIntent(doc, event => {
    if (!event.isTrusted) return;
    userInputAt = Date.now();
    inputAfterAim = !!aim;
  }, inputs.signal);
  try {
    while (Date.now() < deadline) {
      const active = boundPage(doc, target.conversationId, signal);
      if (!active.ok) return active;
      if (inputAfterAim) return { ok: false, error: problem('ABORTED') };
      const root = conversationRoot(doc);
      if (!root) {
        if (!recovering && !aim && !shell && !seeker) return { ok: false, error: problem('ADAPTER_UNAVAILABLE') };
        await waitForLayout(view, 64, signal);
        continue;
      }
      const exact = reader.find(root, target.messageId, target.headingId);
      const now = Date.now();
      if (exact) {
        const top = exact.getBoundingClientRect().top;
        const scroller = scrollContainer(doc, exact);
        if (aim?.element === exact && aim.scroller === scroller) {
          const scrollDelta = scroller.scrollTop - aim.scrollTop;
          // A moved viewport with an unchanged content offset is an independent scroll.
          // Correct layout shifts, but leave a reader who has already moved on in place.
          if (scroller.scrollHeight === aim.extent && Math.abs(scrollDelta) > 1 && Math.abs(top - aim.top + scrollDelta) <= 1) {
            userInputAt = now;
            return { ok: false, error: problem('ABORTED') };
          }
        }
        const verifying = aim !== undefined;
        const displaced = !aim || aim.scroller !== scroller || Math.abs(top - aim.top) > 1;
        if (displaced) {
          remember(scroller);
          alignMessage(doc, exact, scroller);
          aim = { element: exact, scroller, top: exact.getBoundingClientRect().top, scrollTop: scroller.scrollTop, extent: scroller.scrollHeight, at: now };
        }
        // Streaming can move the target on every sample. Verify the live ID at its corrected
        // position and let the layout observer handle later frames without waiting for quiet.
        if (verifying && visibleBounds(doc, exact) &&
            (!displaced || reader.find(root, target.messageId, target.headingId) === exact)) {
          reached = true;
          return { ok: true, value: { element: exact, scroller, top: exact.getBoundingClientRect().top } };
        }
        if (aim && now - aim.at >= 400) return notRendered();
        await waitForLayout(view, 64, signal);
        continue;
      }
      // A render may detach the real message for a frame before placing its replacement.
      if (recovering && now - started < 350) { await waitForLayout(view, 64, signal); continue; }
      const parent = target.headingId ? reader.find(root, target.messageId) : undefined;
      // A fully rendered message may have been edited. Only its exact heading can complete a jump.
      if (parent && !readOrder && !shell) return notRendered();
      const hint = parent ?? findTurnShell(root, target);
      if (hint && (!shell || now - shellAt < (readOrder ? 4000 : 5000))) {
        if (!shell) {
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
          void readOrder(target.conversationId, orderRequest.signal, target.messageId).then(
            result => { order = result; },
            () => { order = { ok: false, error: problem('UNAVAILABLE') }; },
          );
        }
      } else if (seeker) {
        if (userInputAt !== undefined) {
          // A real wheel event can be the site's mount trigger. Give it time to render
          // without issuing more estimated scrolls after the user took control.
          if (now - userInputAt > 1200) return { ok: false, error: problem('ABORTED') };
          await waitForLayout(view, 100, signal);
          continue;
        }
        const move = seeker.next(doc, root, target.conversationId);
        if (move) {
          if (!attempts.allow(move.scroller, move.top)) return notRendered();
          remember(move.scroller);
          move.scroller.scrollTo({ top: move.top, behavior: 'instant' });
          lastMove = now;
        } else if (now - lastMove >= 5000) return notRendered();
      } else if (!aim || now - aim.at > 1800) {
        return notRendered();
      }
      await waitForLayout(view, 100, signal);
    }
    const active = boundPage(doc, target.conversationId, signal);
    if (!active.ok) return active;
    return conversationRoot(doc) ? notRendered() : { ok: false, error: problem('ADAPTER_UNAVAILABLE') };
  } catch {
    return { ok: false, error: problem('ADAPTER_UNAVAILABLE') };
  } finally {
    orderRequest?.abort();
    inputs.abort();
    if (!recovering && !reached && userInputAt === undefined && origin?.scroller.isConnected && boundPage(doc, target.conversationId, signal).ok) {
      origin.scroller.scrollTo({ top: origin.top, behavior: 'instant' });
    }
  }
}
