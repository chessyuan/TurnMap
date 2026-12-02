import { Visibility } from '../../extraction/visible';
import { scrollContainer } from './scroll';
import { messageBox } from './turns';

interface Anchor { rank: number; offset: number }

function mountedNeighbors(root: Element, ranks: ReadonlyMap<string, number>, target: number, conversationId: string) {
  const markers: { rank: number; node: Element }[] = [];
  for (const node of root.querySelectorAll('[data-message-id],[data-chatgpt-search-message-ids]')) {
    const id = node.getAttribute('data-message-id') ?? node.getAttribute('data-chatgpt-search-message-ids')?.trim().split(/\s+/u)[0];
    const rank = id ? ranks.get(id) : undefined;
    if (rank !== undefined && rank !== target) markers.push({ rank, node });
  }
  // Style and geometry reads are considerably more expensive than comparing indexed ranks.
  markers.sort((a, b) => Math.abs(a.rank - target) - Math.abs(b.rank - target));
  const visible = new Visibility();
  const neighbors = new Map<boolean, { rank: number; element: Element; rect: DOMRect }>();
  for (const { rank, node } of markers) {
    const older = rank < target;
    if (neighbors.has(older)) continue;
    const tagged = node.closest('[data-conversation-id]')?.getAttribute('data-conversation-id') ??
      node.closest('[data-chatgpt-conversation-selection-target]')?.getAttribute('data-chatgpt-conversation-selection-target');
    if ((tagged && tagged !== conversationId) || !visible.allows(node)) continue;
    const element = messageBox(node, visible);
    const rect = element.getBoundingClientRect();
    if (rect.height) neighbors.set(older, { rank, element, rect });
    if (neighbors.size === 2) break;
  }
  return [...neighbors.values()];
}

/** Refine the estimated offset with measured rows on either side of the requested ID. */
export class IndexedScroll {
  private readonly ranks: Map<string, number>;
  private readonly target: number;
  private scroller?: Element;
  private extent = -1;
  private before: Anchor | undefined;
  private after: Anchor | undefined;
  private lastEdgeRank: number | undefined;

  constructor(order: readonly string[], messageId: string) {
    this.ranks = new Map(order.map((id, i) => [id, i]));
    this.target = this.ranks.get(messageId) ?? -1;
  }

  next(doc: Document, root: Element, conversationId: string): { scroller: Element; top: number } | undefined {
    if (this.target < 0) return;
    const anchors = mountedNeighbors(root, this.ranks, this.target, conversationId);
    if (!anchors.length) return;
    const scroller = scrollContainer(doc, anchors[0]!.element);
    const extent = scroller.scrollHeight - scroller.clientHeight;
    if (extent <= 0) return;
    if (this.scroller !== scroller || this.extent !== extent) {
      this.scroller = scroller;
      this.extent = extent;
      this.before = this.after = undefined;
    }
    const view = doc.defaultView!;
    const reverse = view.getComputedStyle(scroller).flexDirection === 'column-reverse';
    const origin = reverse ? -extent : 0;
    const current = scroller.scrollTop - origin;
    const top = scroller === doc.scrollingElement ? 0 : scroller.getBoundingClientRect().top;
    const height = scroller.clientHeight;
    for (const { rank, rect } of anchors) {
      // The target is beyond this row. Its near edge can be many screens from the row's midpoint.
      const edge = rank < this.target ? rect.bottom : rect.top;
      const offset = Math.max(0, Math.min(extent, current + edge - top - height / 2));
      if (rank < this.target && (!this.before || rank >= this.before.rank)) this.before = { rank, offset };
      if (rank > this.target && (!this.after || rank <= this.after.rank)) this.after = { rank, offset };
    }
    if (!this.before && !this.after) return;
    const lower = this.before ?? { rank: 0, offset: 0 };
    const upper = this.after ?? { rank: this.ranks.size - 1, offset: extent };
    let offset: number;
    // A paginated feed can currently end at a mounted row. Visit that edge to load the next page.
    const atOlderEdge = !this.before && upper.offset <= height;
    const atNewerEdge = !this.after && extent - lower.offset <= height;
    if (atOlderEdge || atNewerEdge) {
      offset = atOlderEdge ? 0 : extent;
      const rank = atOlderEdge ? upper.rank : lower.rank;
      // Some paginators remain at scrollTop zero after prepending. Re-enter the edge
      // once per newly observed boundary, never repeatedly for a stalled page.
      if (Math.abs(current - offset) < 1 && rank !== this.lastEdgeRank) {
        const step = Math.min(32, extent);
        offset = atOlderEdge ? step : extent - step;
      }
      this.lastEdgeRank = rank;
    } else {
      const fraction = (this.target - lower.rank) / (upper.rank - lower.rank);
      offset = lower.offset + fraction * (upper.offset - lower.offset);
    }
    if (Math.abs(offset - current) >= 1) return { scroller, top: origin + offset };
  }
}
