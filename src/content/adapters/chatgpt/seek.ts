import { Visibility } from '../../extraction/visible';
import { scrollContainer } from './scroll';
import { messageBox } from './turns';

interface Anchor { rank: number; offset: number; stride: number }
interface Row { rank: number; element: Element; rect: DOMRect }

// Reuse the rectangles already read for the reading marker. Keep only numbers for
// the current conversation and layout, never DOM references to recycled rows.
const measurements = new WeakMap<Element, {
  id: string; width: number; height: number; extent: number; since: number; positions: Map<string, number>;
}>();

export function forgetMeasurements(scroller: Element) { measurements.delete(scroller); }

export function measuredPositions(scroller: Element, id: string) {
  const { clientWidth: width, clientHeight: height, scrollHeight: extent } = scroller;
  const prior = measurements.get(scroller);
  if (prior && prior.id === id && prior.width === width && prior.height === height && prior.extent === extent &&
      Date.now() - prior.since < 60_000) {
    return prior.positions;
  }
  const positions = new Map<string, number>();
  measurements.set(scroller, { id, width, height, extent, since: Date.now(), positions });
  return positions;
}

function measure(previous: Anchor | undefined, rank: number, offset: number): Anchor {
  const stride = !previous ? 0 : rank === previous.rank ? previous.stride :
    Math.max(0, (offset - previous.offset) / (rank - previous.rank));
  return { rank, offset, stride };
}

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
  const neighbors: Row[] = [];
  for (const { rank, node } of markers) {
    if (neighbors.some(row => row.rank === rank)) continue;
    const tagged = node.closest('[data-conversation-id]')?.getAttribute('data-conversation-id') ??
      node.closest('[data-chatgpt-conversation-selection-target]')?.getAttribute('data-chatgpt-conversation-selection-target');
    if ((tagged && tagged !== conversationId) || !visible.allows(node)) continue;
    const element = messageBox(node, visible);
    const rect = element.getBoundingClientRect();
    if (rect.height) neighbors.push({ rank, element, rect });
    if (neighbors.length === 3) break;
  }
  return neighbors;
}

// A uniform virtual window gives an absolute destination even in a partial directory.
// Ranks may include answers which are absent from the DOM. Use the measured rank gaps.
function project(rows: Row[], target: number, doc: Document, scroller: Element) {
  const [a, b, c] = rows;
  if (!a || !b || !c || b.rank - a.rank !== c.rank - b.rank ||
      (target - a.rank) % (b.rank - a.rank) !== 0) return;
  const gap = b.rect.top - a.rect.top;
  if (gap / (b.rank - a.rank) <= 0 || Math.abs(c.rect.top - b.rect.top - gap) > 0.5 ||
      scrollContainer(doc, b.element) !== scroller || scrollContainer(doc, c.element) !== scroller) return;
  return a.rect.top + gap * (target - a.rank) / (b.rank - a.rank);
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
  private usedMeasurement = false;
  private awaitingRank: number | undefined;

  constructor(order: readonly string[], private readonly messageId: string) {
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
      this.awaitingRank = undefined;
    }
    const view = doc.defaultView!;
    const reverse = view.getComputedStyle(scroller).flexDirection === 'column-reverse';
    const origin = reverse ? -extent : 0;
    const current = scroller.scrollTop - origin;
    const top = scroller === doc.scrollingElement ? 0 : scroller.getBoundingClientRect().top + scroller.clientTop;
    const height = scroller.clientHeight;
    // Account for the page's reading line and leave space for a sticky header.
    const inset = Math.min(96, height / 4) - 4;
    // Wait for fresh ranks, not fresh nodes. Some lists recycle their entire window.
    if (this.awaitingRank === anchors[0]!.rank) return;
    this.awaitingRank = undefined;
    const projected = project(anchors, this.target, doc, scroller);
    if (!this.usedMeasurement) {
      this.usedMeasurement = true;
      const measured = measuredPositions(scroller, conversationId).get(this.messageId);
      if (measured !== undefined) {
        const offset = Math.max(0, Math.min(extent, measured - origin - inset));
        // Reflow can preserve total height while moving the target. Reject an
        // obsolete edge or wrong direction when the live window contradicts it.
        const toward = this.target - anchors[0]!.rank;
        const edge = offset < 1 || offset > extent - 1;
        const predicted = projected === undefined ? undefined : current + projected - top - inset;
        const conflicts = (offset - current) * toward <= 0 ||
          (edge && predicted !== undefined && predicted > height && predicted < extent - height);
        if (!conflicts && Math.abs(offset - current) >= 1) {
          this.awaitingRank = anchors[0]!.rank;
          return { scroller, top: origin + offset };
        }
      }
    }
    for (const { rank, rect } of anchors) {
      // The target is beyond this row. Its near edge can be many screens from the row's midpoint.
      const edge = rank < this.target ? rect.bottom : rect.top;
      const offset = Math.max(0, Math.min(extent, current + edge - top - height / 2));
      if (rank < this.target && (!this.before || rank >= this.before.rank)) this.before = measure(this.before, rank, offset);
      if (rank > this.target && (!this.after || rank <= this.after.rank)) this.after = measure(this.after, rank, offset);
    }
    const lower = this.before, upper = this.after;
    if (projected !== undefined) {
      const destination = current + projected - top - inset;
      // Do not extrapolate outside the document or past a measured opposite boundary.
      if (destination >= (lower?.offset ?? -height) && destination <= (upper?.offset ?? extent + height)) {
        const offset = Math.max(0, Math.min(extent, destination));
        if (Math.abs(offset - current) >= 1) {
          this.awaitingRank = anchors[0]!.rank;
          return { scroller, top: origin + offset };
        }
      }
    }
    let offset: number;
    if (lower && upper) {
      const fraction = (this.target - lower.rank) / (upper.rank - lower.rank);
      offset = lower.offset + fraction * (upper.offset - lower.offset);
    } else {
      const anchor = lower ?? upper;
      if (!anchor) return;
      const edge = lower ? extent : 0;
      if (Math.abs(anchor.offset - edge) <= height) {
        // A paginator can stay at scrollTop zero after prepending. Re-enter its
        // edge once per new boundary, never repeatedly for a stalled page.
        offset = edge;
        if (Math.abs(current - edge) < 1 && anchor.rank !== this.lastEdgeRank) {
          offset += (lower ? -1 : 1) * Math.min(32, extent);
        }
        this.lastEdgeRank = anchor.rank;
      } else {
        // A partial directory's first and last IDs need not lie at the scroll limits.
        // Expose a neighbor, then close half the measured distance on each new window.
        const gap = Math.abs(anchor.rank - this.target) - 1;
        const step = Math.max(height / 4, gap * anchor.stride / 2);
        offset = Math.max(0, Math.min(extent, anchor.offset + (lower ? step : -step)));
      }
    }
    if (Math.abs(offset - current) >= 1) return { scroller, top: origin + offset };
  }
}
