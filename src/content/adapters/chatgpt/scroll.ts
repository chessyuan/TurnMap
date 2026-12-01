import type { ConversationSnapshot, HistoryStep, MessageRef, Result } from '../../../shared';
import { watchWindows } from '../../observers/windows';
import { boundPage, conversationRoot, problem } from './page';
import { TurnReader, type NodeOwners } from './turns';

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

export async function revealMessage(doc: Document, target: MessageRef, owners: NodeOwners, signal?: AbortSignal): Promise<Result<void>> {
  const page = boundPage(doc, target?.conversationId, signal);
  if (!page.ok) return page;
  if (typeof target.messageId !== 'string' || !target.messageId.trim()) return { ok: false, error: problem('INVALID_INPUT') };
  if (target.headingId !== undefined && (typeof target.headingId !== 'string' || !target.headingId.trim())) {
    return { ok: false, error: problem('INVALID_INPUT') };
  }
  if (!conversationRoot(doc)) return { ok: false, error: problem('ADAPTER_UNAVAILABLE') };
  const locate = () => {
    const root = conversationRoot(doc);
    return root && new TurnReader(target.conversationId, owners).find(root, target.messageId, target.headingId);
  };
  try {
    const initial = locate();
    if (!initial) return { ok: false, error: problem('NOT_RENDERED') };
    initial.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    // Layout can replace the original target during the synchronously requested scroll.
    await new Promise<void>((resolve) => {
      const view = doc.defaultView!;
      const timer = view.setTimeout(finish, 32);
      function finish() {
        view.clearTimeout(timer);
        signal?.removeEventListener('abort', finish);
        resolve();
      }
      signal?.addEventListener('abort', finish, { once: true });
      if (signal?.aborted) finish();
    });
    const active = boundPage(doc, target.conversationId, signal);
    if (!active.ok) return active;
    const verified = locate();
    return verified && visibleBounds(doc, verified)
      ? { ok: true, value: undefined } : { ok: false, error: problem('NOT_RENDERED') };
  } catch {
    return { ok: false, error: problem('ADAPTER_UNAVAILABLE') };
  }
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
