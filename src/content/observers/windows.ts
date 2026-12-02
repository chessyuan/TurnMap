import type { ConversationMetadata, ConversationSnapshot, TurnMapError } from '../../shared';
import { boundPage, conversationRoot, problem } from '../adapters/chatgpt/page';
import { atStart, TurnReader, type NodeOwners, type RenderedMessage } from '../adapters/chatgpt/turns';
import { Visibility } from '../extraction/visible';
import { BranchTracker } from './branches';

type Placement = ConversationSnapshot['placement'];
type Emit = (snapshot: ConversationSnapshot, rows: RenderedMessage[]) => void;

function sameWindow(left: ConversationSnapshot, right: ConversationSnapshot): boolean {
  return left.metadata.title === right.metadata.title && left.metadata.url === right.metadata.url
    && left.historyStartReached === right.historyStartReached && left.messages.length === right.messages.length
    && left.messages.every((a, i) => {
      const b = right.messages[i]!;
      return a === b || a.messageId === b.messageId && a.text === b.text && a.state === b.state && a.role === b.role
        && a.headings?.length === b.headings?.length && (a.headings ?? []).every((h, j) => h.id === b.headings?.[j]?.id);
    });
}

/** Sibling references on mutation records survive removal; a scroll delta alone cannot prove order. */
class WindowTracker {
  private previous?: ConversationSnapshot;
  private previousRows: RenderedMessage[] = [];
  private readonly seen = new Set<string>();
  private positions = new WeakMap<Element, Map<number, string>>();

  constructor(private readonly reader: TurnReader, private readonly timestamp: () => number,
    private readonly branches: BranchTracker) {}

  update(root: Element, metadata: ConversationMetadata, records: readonly MutationRecord[], emit: Emit): boolean {
    this.reader.invalidate(records);
    const visible = new Visibility();
    const rows = this.reader.read(root, visible);
    if (!rows.length && this.seen.size && this.previous?.metadata.title === metadata.title) return true;
    const historyStartReached = atStart(root, rows[0], visible);
    const branchSwitch = this.branches.inspect(rows, historyStartReached, root);
    const branchCheck = this.branches.branchCheck;
    if (branchSwitch) {
      this.seen.clear();
      this.positions = new WeakMap();
    }
    let placement: Placement = { kind: 'overlap' };
    if (!branchCheck && rows.length && this.seen.size && !rows.some((row) => this.seen.has(row.message.messageId))) {
      const anchor = this.anchor(rows, records);
      if (!anchor) return this.branches.awaitingTarget;
      placement = anchor;
    }
    this.previousRows = rows;
    const snapshot = {
      metadata, observedAt: this.previous?.observedAt ?? 0, messages: rows.map((row) => row.message),
      placement, historyStartReached, ...(branchSwitch ? { branchSwitch } : {}), ...(branchCheck ? { branchCheck } : {}),
    };
    if (!branchCheck && !branchSwitch && this.previous && sameWindow(this.previous, snapshot)) return true;
    snapshot.observedAt = this.timestamp();
    for (const row of rows) {
      this.seen.add(row.message.messageId);
      if (row.position) {
        const { list, index } = row.position;
        const known = this.positions.get(list) ?? new Map<number, string>();
        known.set(index, row.message.messageId);
        this.positions.set(list, known);
      }
    }
    this.previous = snapshot;
    emit(snapshot, rows);
    return true;
  }

  private anchor(rows: RenderedMessage[], records: readonly MutationRecord[]): Placement | null {
    const first = rows[0]!;
    const last = rows.at(-1)!;
    for (const record of records) {
      if (record.type !== 'childList') continue;
      const removed = this.previousRows.filter((old) => [...record.removedNodes].some((node) => node.contains(old.element)));
      for (const side of ['before', 'after'] as const) {
        const edge = side === 'before' ? last : first;
        // The remove record can witness the very same adjacency from the old window's side.
        const newNeighbor = side === 'before' ? record.previousSibling : record.nextSibling;
        const removedEdge = side === 'before' ? removed[0] : removed.at(-1);
        if (removedEdge && newNeighbor?.contains(edge.element)) return { kind: side, anchorId: removedEdge.message.messageId };
        if (![...record.addedNodes].some((node) => node.contains(edge.element))) continue;
        let neighbor = side === 'before' ? record.nextSibling : record.previousSibling;
        while (neighbor && neighbor.nodeType !== 1) {
          neighbor = side === 'before' ? neighbor.nextSibling : neighbor.previousSibling;
        }
        if (!neighbor) continue;
        // Detached neighbors are used by identity only. Their CSS visibility can no longer be verified.
        const adjacent = this.previousRows.filter((row) => neighbor.contains(row.element));
        const id = (side === 'before' ? adjacent[0] : adjacent.at(-1))?.message.messageId;
        if (id && this.seen.has(id)) return { kind: side, anchorId: id };
      }
    }
    const after = last.position && this.positions.get(last.position.list)?.get(last.position.index + 1);
    if (after) return { kind: 'before', anchorId: after };
    const before = first.position && this.positions.get(first.position.list)?.get(first.position.index - 1);
    return before ? { kind: 'after', anchorId: before } : null;
  }
}

export function watchWindows(doc: Document, id: string, owners: NodeOwners, timestamp: () => number,
  signal: AbortSignal, emit: Emit, fail: (error: TurnMapError) => void): () => void {
  const branches = new BranchTracker();
  const tracker = new WindowTracker(new TurnReader(id, owners), timestamp, branches);
  const detach = branches.listen(doc);
  const stop = watchConversationDom(doc, id, signal, (root, metadata, records) => {
    if (!root) {
      emit({ metadata, observedAt: timestamp(), messages: [], placement: { kind: 'overlap' }, historyStartReached: false }, []);
    } else if (!tracker.update(root, metadata, records, emit)) return problem('ORDER_CONFLICT');
  }, error => { detach(); fail(error); });
  return () => { detach(); stop(); };
}

type DomChange = (root: Element | null, metadata: ConversationMetadata, records: readonly MutationRecord[]) => TurnMapError | void;

export function watchConversationDom(doc: Document, id: string, signal: AbortSignal,
  change: DomChange, fail: (error: TurnMapError) => void): () => void {
  const bound = boundPage(doc, id, signal);
  if (!bound.ok) { fail(bound.error); return () => {}; }
  const view = doc.defaultView;
  if (!view) { fail(problem('ADAPTER_UNAVAILABLE')); return () => {}; }
  let stopped = false;
  let routeTimer: number | undefined;
  let mountTimer: number | undefined;
  let lastRoot: Element | null = null;
  let initial = true;
  const observer = new view.MutationObserver((records) => refresh(records));
  const navigation = (view as Window & { navigation?: EventTarget }).navigation;
  const checkRoute = () => {
    if (stopped) return;
    const page = boundPage(doc, id, signal);
    if (!page.ok) { stop(); fail(page.error); }
  };
  function stop() {
    if (stopped) return;
    stopped = true;
    observer.disconnect();
    view!.clearInterval(routeTimer);
    view!.clearTimeout(mountTimer);
    view!.removeEventListener('popstate', checkRoute);
    view!.removeEventListener('hashchange', checkRoute);
    navigation?.removeEventListener('currententrychange', checkRoute);
    signal.removeEventListener('abort', checkRoute);
  }
  function refresh(records: readonly MutationRecord[]) {
    if (stopped) return;
    const page = boundPage(doc, id, signal);
    if (!page.ok) { stop(); fail(page.error); return; }
    try {
      const root = conversationRoot(doc);
      if (!root) {
        if (mountTimer === undefined) mountTimer = view!.setTimeout(() => {
          stop(); fail(problem('ADAPTER_UNAVAILABLE'));
        }, 5_000);
        if (initial || lastRoot) {
          initial = false;
          lastRoot = null;
          change(null, page.value, records);
        }
        return;
      }
      view!.clearTimeout(mountTimer);
      mountTimer = undefined;
      if (!initial && root === lastRoot && !records.some((r) => root.contains(r.target)
        || r.target.contains(root) || doc.head?.contains(r.target))) return;
      lastRoot = root;
      initial = false;
      const error = change(root, page.value, records);
      if (error) { stop(); fail(error); }
    } catch {
      stop(); fail(problem('ADAPTER_UNAVAILABLE'));
    }
  }
  signal.addEventListener('abort', checkRoute, { once: true });
  view.addEventListener('popstate', checkRoute);
  view.addEventListener('hashchange', checkRoute);
  navigation?.addEventListener('currententrychange', checkRoute);
  // pushState has no popstate event. Check the bound route without rescanning messages.
  if (!navigation) routeTimer = view.setInterval(checkRoute, 150);
  observer.observe(doc.documentElement, {
    subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: [
      'class', 'id', 'style', 'role', 'open', 'hidden', 'inert', 'contenteditable', 'alt',
      'aria-hidden', 'aria-busy', 'aria-label', 'aria-posinset', 'aria-setsize',
      'data-testid', 'data-state', 'data-role', 'data-turn', 'data-turn-key', 'data-turn-id', 'data-turn-id-container',
      'data-thread-find-target', 'data-conversation-id',
      'data-message-id', 'data-message-author-role', 'data-chatgpt-search-unit-key', 'data-chatgpt-search-message-ids',
      'data-content-search-unit-key', 'data-response-body', 'data-user-message-bubble',
      'data-app-action-timeline-scroll', 'data-chatgpt-conversation-selection-target',
      'data-message-content', 'data-message-content-type', 'data-message-channel', 'data-channel', 'data-message-status',
      'data-is-streaming', 'data-is-thinking', 'data-first-message-id', 'data-attachment-name', 'data-filename',
    ],
  });
  refresh([]);
  return stop;
}
