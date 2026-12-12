import type { ConversationSnapshot, HistoryStep, Result } from '../../../shared';
import { watchWindows } from '../../observers/windows';
import { boundPage, conversationRoot, problem } from './page';
import { TurnReader, type NodeOwners } from './turns';

export function waitForLayout(view: Window, ms: number, signal: AbortSignal, route?: EventTarget) {
  return new Promise<void>(resolve => {
    const timer = view.setTimeout(finish, ms);
    function finish() {
      view.clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      route?.removeEventListener('currententrychange', finish);
      resolve();
    }
    signal.addEventListener('abort', finish, { once: true });
    route?.addEventListener('currententrychange', finish, { once: true });
    if (signal.aborted) finish();
  });
}

/** Two controllers can keep restoring each other's scroll, even as row heights change slightly. */
export class ScrollAttempts {
  private recent: { scroller: Element; from: number; to: number }[] = [];

  allow(scroller: Element, to: number, correction = false) {
    const from = scroller.scrollTop;
    const distance = Math.abs(to - from);
    // Small seeks can legitimately retrigger a paginator. After landing, even
    // small repeated corrections from the same offset produce visible shaking.
    if (!correction && distance < Math.max(32, scroller.clientHeight / 2)) return true;
    const tolerance = Math.min(distance / 4, Math.max(4, Math.min(64, scroller.clientHeight / 8)));
    const fromHere = this.recent.filter(move => move.scroller === scroller && Math.abs(move.from - from) <= tolerance &&
      Math.sign(move.to - move.from) === Math.sign(to - from));
    if (fromHere.length >= 2 || fromHere.some(move => Math.abs(move.to - to) <= tolerance)) return false;
    this.recent.push({ scroller, from, to });
    if (this.recent.length > 4) this.recent.shift();
    return true;
  }
}

export function scrollContainer(doc: Document, start: Element): Element {
  for (let el: Element | null = start; el; el = el.parentElement) {
    const style = doc.defaultView?.getComputedStyle(el);
    const overflow = style?.overflowY || style?.overflow;
    if (overflow && /^(auto|scroll|overlay)$/.test(overflow) && el.scrollHeight > el.clientHeight) return el;
  }
  return doc.scrollingElement ?? doc.documentElement;
}

export function visibleBounds(doc: Document, element: Element) {
  const view = doc.defaultView!;
  const rect = element.getBoundingClientRect();
  let top = Math.max(0, rect.top), bottom = Math.min(view.innerHeight, rect.bottom);
  let left = Math.max(0, rect.left), right = Math.min(view.innerWidth, rect.right);
  for (let el = element.parentElement; el; el = el.parentElement) {
    const style = view.getComputedStyle(el);
    const clipY = /^(auto|scroll|hidden|clip|overlay)$/.test(style.overflowY || style.overflow);
    const clipX = /^(auto|scroll|hidden|clip|overlay)$/.test(style.overflowX || style.overflow);
    if (!clipX && !clipY) continue;
    const box = el.getBoundingClientRect();
    if (clipY) { top = Math.max(top, box.top); bottom = Math.min(bottom, box.bottom); }
    if (clipX) { left = Math.max(left, box.left); right = Math.min(right, box.right); }
  }
  return bottom > top && right > left ? { top, bottom, left, right } : null;
}

export function alignMessage(doc: Document, element: Element, scroller: Element) {
  const bounds = scroller === doc.scrollingElement || scroller === doc.documentElement ? null : visibleBounds(doc, scroller);
  const top = bounds?.top ?? 0;
  const height = (bounds?.bottom ?? doc.defaultView!.innerHeight) - top;
  const center = { block: 'center', inline: 'nearest', behavior: 'instant' } as const;
  if (element.getBoundingClientRect().height <= height) { element.scrollIntoView(center); return; }
  // Put the first line of an oversized turn in reading space below the sticky chat header.
  const offset = element.getBoundingClientRect().top - top - Math.min(96, height / 4);
  if (Math.abs(offset) > 1) scroller.scrollTo({ top: scroller.scrollTop + offset, behavior: 'instant' });
}

export function readEarlierWindow(doc: Document, id: string, owners: NodeOwners, timestamp: () => number,
  signal: AbortSignal): Promise<Result<HistoryStep>> {
  const page = boundPage(doc, id, signal);
  if (!page.ok) return Promise.resolve(page);
  const view = doc.defaultView!;
  return new Promise((resolve) => {
    let settled = false;
    let stop: (() => void) | undefined;
    let tick: number | undefined;
    let deadline: number | undefined;
    let initial: ConversationSnapshot | undefined;
    let scroller: Element | undefined;
    let earliest: Element | undefined;
    function finish(result: Result<HistoryStep>) {
      if (settled) return;
      settled = true;
      stop?.();
      view.clearInterval(tick);
      view.clearTimeout(deadline);
      resolve(result);
    }
    function advance() {
      const active = boundPage(doc, id, signal);
      if (!active.ok) { finish(active); return; }
      if (initial?.messages.length && !earliest?.isConnected) {
        const root = conversationRoot(doc);
        const head = initial?.messages[0]?.messageId;
        if (root && head) {
          earliest = new TurnReader(id, owners).find(root, head);
          if (earliest) scroller = scrollContainer(doc, earliest);
        }
      }
      if (!scroller?.isConnected || scroller.scrollTop <= 0) return;
      // Retain an overlapping fraction of the viewport for virtual lists.
      const height = scroller.clientHeight || view.innerHeight;
      let distance = Math.max(1, Math.floor(height * 0.75));
      if (earliest?.isConnected) {
        const top = scroller === doc.scrollingElement ? 0 : scroller.getBoundingClientRect().top;
        // Large nonvirtualized windows are already captured. Approach their known head first.
        distance = Math.max(distance, top - earliest.getBoundingClientRect().top - height * 0.25);
      }
      scroller.scrollTop = Math.max(0, scroller.scrollTop - distance);
    }
    deadline = view.setTimeout(() => {
      const active = boundPage(doc, id, signal);
      if (!active.ok) finish(active);
      else if (!conversationRoot(doc)) finish({ ok: false, error: problem('ADAPTER_UNAVAILABLE') });
      else finish({ ok: true, value: { kind: 'stalled' } });
    }, 5_000);
    stop = watchWindows(doc, id, owners, timestamp, signal, (snapshot, rows) => {
      if (settled) return;
      earliest = rows[0]?.element;
      if (earliest?.isConnected) scroller = scrollContainer(doc, earliest);
      const head = initial?.messages[0]?.messageId;
      const overlapsHead = head && snapshot.messages.findIndex((m) => m.messageId === head) > 0;
      const beforeHead = head && snapshot.placement.kind === 'before' && snapshot.placement.anchorId === head;
      if (snapshot.historyStartReached || (initial && (overlapsHead || beforeHead || (!head && rows.length)))) {
        finish({ ok: true, value: { kind: 'snapshot', snapshot } });
      }
      initial ??= snapshot;
    }, (error) => finish({ ok: false, error }));
    if (settled) { stop(); return; }
    tick = view.setInterval(advance, 64);
    advance();
  });
}
