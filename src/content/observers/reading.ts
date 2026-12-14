import type { MessageRef, Result } from '../../shared';
import { boundPage, problem } from '../adapters/chatgpt/page';
import { scrollContainer, visibleBounds } from '../adapters/chatgpt/scroll';
import { forgetMeasurements, measuredPositions } from '../adapters/chatgpt/seek';
import { TurnReader, type NodeOwners, type RenderedMessage } from '../adapters/chatgpt/turns';
import { Visibility } from '../extraction/visible';
import { resultStream } from './stream';
import { watchConversationDom } from './windows';

function readingAtViewport(doc: Document, id: string, rows: readonly RenderedMessage[]): MessageRef | null {
  const view = doc.defaultView!;
  const first = rows.find((row) => row.element.isConnected);
  if (!first || doc.visibilityState === 'hidden') return null;
  const container = scrollContainer(doc, first.element);
  const documentScroll = container === doc.scrollingElement || container === doc.documentElement;
  const viewport = documentScroll ? { top: 0, bottom: view.innerHeight } : visibleBounds(doc, container);
  if (!viewport) return null;
  const { top, bottom } = viewport;
  const positions = measuredPositions(container, id);
  const origin = container.scrollTop - (documentScroll ? 0 : container.getBoundingClientRect().top + container.clientTop);
  const line = top + (bottom - top) / 4;
  let active: RenderedMessage | undefined;
  let distance = Infinity;
  for (const row of rows) {
    if (!row.element.isConnected) continue;
    const rect = row.element.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    positions.set(row.message.messageId, origin + rect.top);
    if (rect.bottom <= top || rect.top >= bottom) continue;
    const clipped = visibleBounds(doc, row.element);
    if (!clipped) continue;
    const delta = Math.max(clipped.top - line, line - clipped.bottom, 0);
    if (delta >= distance) continue;
    active = row;
    distance = delta;
    if (!delta) break;
  }
  if (!active) return null;
  const target = { conversationId: id, messageId: active.message.messageId };
  let section: string | undefined;
  for (const [headingId, heading] of active.headingTargets) {
    const rect = heading.getBoundingClientRect();
    if (heading.isConnected && rect.width > 0 && rect.height > 0 && rect.top <= line) section = headingId;
  }
  return section === undefined ? target : { ...target, headingId: section };
}

export function readingStream(doc: Document, id: string, owners: NodeOwners, signal: AbortSignal): AsyncIterable<Result<MessageRef | null>> {
  return resultStream<MessageRef | null>((emit, fail) => {
    const bound = boundPage(doc, id, signal);
    if (!bound.ok) { fail(bound.error); return () => {}; }
    const view = doc.defaultView!;
    const reader = new TurnReader(id, owners);
    let previous: MessageRef | null | undefined;
    let rows: RenderedMessage[] = [];
    let frame: number | undefined;
    function sample() {
      frame = undefined;
      const page = boundPage(doc, id, signal);
      if (!page.ok) { fail(page.error); return; }
      try {
        const next = readingAtViewport(doc, id, rows);
        if (previous !== undefined && previous?.messageId === next?.messageId && previous?.headingId === next?.headingId) return;
        previous = next;
        emit(next);
      } catch { fail(problem('ADAPTER_UNAVAILABLE')); }
    }
    function schedule() {
      if (frame === undefined) frame = view.requestAnimationFrame(sample);
    }
    const resize = view.ResizeObserver ? new view.ResizeObserver(schedule) : undefined;
    let measured: Element | null = null;
    function visibilityChanged() {
      if (measured) forgetMeasurements(measured);
      if (doc.visibilityState !== 'hidden') { schedule(); return; }
      if (frame !== undefined) view.cancelAnimationFrame(frame);
      sample();
    }
    doc.addEventListener('scroll', schedule, true);
    doc.addEventListener('load', schedule, true);
    doc.addEventListener('visibilitychange', visibilityChanged);
    view.addEventListener('scroll', schedule, { passive: true });
    view.addEventListener('resize', schedule);
    const stop = watchConversationDom(doc, id, signal, (root, _metadata, records) => {
      reader.invalidate(records);
      rows = root ? reader.read(root, new Visibility()) : [];
      const container = rows[0] ? scrollContainer(doc, rows[0].element) : root;
      if (container !== measured) {
        if (measured) resize?.unobserve(measured);
        measured = container;
        if (measured) resize?.observe(measured);
      }
      if (previous === undefined) sample();
      else schedule();
    }, fail);
    return () => {
      stop();
      resize?.disconnect();
      doc.removeEventListener('scroll', schedule, true);
      doc.removeEventListener('load', schedule, true);
      doc.removeEventListener('visibilitychange', visibilityChanged);
      view.removeEventListener('scroll', schedule);
      view.removeEventListener('resize', schedule);
      if (frame !== undefined) view.cancelAnimationFrame(frame);
      rows = [];
    };
  }, (_last, next) => next);
}
