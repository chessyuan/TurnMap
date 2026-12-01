import type { ConversationId } from '../../../shared';

const positions = new WeakMap<Document, Map<ConversationId, string>>();

/** Per-tab presentation state. Never stores excerpts, notes, bookmarks or topics. */
export class TocPosition {
  readonly expanded = new Set<string>();
  top = 0;
  private readonly key: string;

  constructor(private readonly doc: Document, private readonly id: ConversationId) {
    this.key = 'turnmap:toc-position:1:' + id;
    let previous = positions.get(doc)?.get(id);
    try {
      previous ??= doc.defaultView?.sessionStorage.getItem(this.key) ?? undefined;
      if (!previous) return;
      const state: unknown = JSON.parse(previous);
      if (!state || typeof state !== 'object') return;
      if ('top' in state && typeof state.top === 'number' && Number.isFinite(state.top)) {
        this.top = Math.max(0, state.top);
      }
      if ('expanded' in state && Array.isArray(state.expanded)) {
        for (const key of state.expanded) if (typeof key === 'string') this.expanded.add(key);
      }
    } catch { /* Session storage can be unavailable for this page. */ }
  }

  save() {
    let memory = positions.get(this.doc);
    if (!memory) positions.set(this.doc, memory = new Map());
    const state = JSON.stringify({ top: this.top, expanded: [...this.expanded] });
    memory.set(this.id, state);
    try {
      this.doc.defaultView?.sessionStorage.setItem(this.key, state);
    } catch { /* The in-document copy still covers closing and remounting. */ }
  }
}
