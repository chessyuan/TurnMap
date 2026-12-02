import type { NavigationItem, Result, TurnDirectory } from '../../../shared';

export interface DirectoryPage {
  items: readonly NavigationItem[];
  before: string | null;
  tip: string | null;
  owner: string | null;
}

type ReadPage = (id: string, before: string | null, size: number, owner: string | null,
  signal: AbortSignal) => Promise<Result<DirectoryPage>>;

/** Holds short previews only for this route. A full legacy graph can serve several batches from memory. */
export class ConversationDirectory implements TurnDirectory {
  items: readonly NavigationItem[] = [];
  loading = false;
  error: string | null = null;
  private messages: readonly NavigationItem[] = [];
  private turns: number[] = [];
  private next: string | null | undefined;
  private tip: string | null = null;
  private owner: string | null = null;
  private used = new Set<string>();
  private listeners = new Set<() => void>();
  private goal = 0;
  private restart = false;
  private published = new Set<string>();

  constructor(private readonly id: string, public batchSize: number, private readonly life: AbortSignal,
    private readonly read: ReadPage) {}

  get hasMore() { return this.next !== null || this.goal < this.turns.length; }
  has(id: string) { return this.published.has(id); }

  /** Use confirmed branch order, while retaining edits and new messages observed by the page. */
  messagesWith(local: readonly NavigationItem[]): readonly NavigationItem[] {
    if (!this.items.length) return local;
    const byId = new Map(local.map(item => [item.messageId, item]));
    const result = this.items.map(item => byId.get(item.messageId) ?? item);
    const newestId = this.items.at(-1)!.messageId;
    let last = local.findIndex(item => item.messageId === newestId);
    if (last < 0) {
      const newestTurn = this.messages[this.turns.at(-1) ?? -1];
      last = local.findIndex(item => item.messageId === newestTurn?.messageId);
      // A different answer to the same question can lead to a different branch.
      // Only extend past the question when the next local row starts a new turn.
      if (last >= 0 && local[last + 1]?.role !== 'user') return result;
    }
    if (last >= 0) result.push(...local.slice(last + 1).filter(item => !this.published.has(item.messageId)));
    return result;
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private notify() {
    if (!this.life.aborted) for (const listener of this.listeners) listener();
  }

  private publish() {
    let start = 0;
    if (this.turns.length > this.goal || this.next !== null) {
      // The leading answer of a split page belongs to a question on an older page.
      start = this.turns[Math.max(0, this.turns.length - this.goal)] ?? this.messages.length;
    }
    this.items = this.messages.slice(start);
    this.published = new Set(this.items.map(item => item.messageId));
  }

  setBatchSize(size: number) {
    if (this.batchSize === size) return;
    this.batchSize = size;
    if (this.error) this.goal = Math.min(this.goal, this.turns.length) + size;
    // An existing window stays open. The next click uses the newly saved batch size.
    this.notify();
  }

  start() { if (!this.goal) this.loadMore(); }

  loadMore() {
    if (this.loading || this.life.aborted || !this.hasMore) return;
    if (!this.error) this.goal = Math.min(this.goal, this.turns.length) + this.batchSize;
    if (this.restart) {
      this.messages = []; this.turns = []; this.next = undefined; this.tip = this.owner = null;
      this.used.clear(); this.restart = false;
      this.goal = this.batchSize;
    }
    void this.fill();
  }

  private async fill() {
    const signal = this.life;
    this.loading = true;
    this.error = null;
    this.notify();
    try {
      // Every useful page adds a turn toward this click's goal. Also bound pages containing only tools.
      let emptyPages = 0;
      while (this.turns.length < this.goal && this.next !== null) {
        if (emptyPages === 3) { this.error = '连续三页没有更早的提问，可继续加载。'; break; }
        const count = this.turns.length;
        const size = Math.min(this.batchSize, this.goal - this.turns.length);
        const page = await this.read(this.id, this.next ?? null, size, this.owner, signal);
        if (signal.aborted) return;
        if (!page.ok) { this.error = page.error.message; this.restart = page.error.code === 'STALE_CURSOR'; break; }
        const { items, before, tip, owner } = page.value;
        if ((before && this.used.has(before)) || (this.tip && tip && this.tip !== tip) ||
            (this.owner && owner && this.owner !== owner) || !this.prepend(items)) {
          this.error = '对话分支或分页已变化，可重新读取目录。';
          this.restart = true;
          break;
        }
        if (before) this.used.add(before);
        this.next = before;
        this.tip ??= tip;
        this.owner ??= owner;
        emptyPages = this.turns.length === count ? emptyPages + 1 : 0;
        if (this.turns.length > count && this.turns.length < this.goal && before !== null) {
          this.publish();
          this.notify();
        }
      }
      if (!this.error) this.publish();
    } catch {
      if (!signal.aborted) this.error = '目录读取中断，可重新加载。';
    } finally {
      this.loading = false;
      this.notify();
    }
  }

  private prepend(page: readonly NavigationItem[]) {
    const ids = new Set(page.map(item => item.messageId));
    if (ids.size !== page.length || page.some(item => item.conversationId !== this.id)) return false;
    const known = new Set(this.messages.map(item => item.messageId));
    const overlap = page.findIndex(item => known.has(item.messageId));
    if (overlap >= 0 && page.slice(overlap).some((item, i) => item.messageId !== this.messages[i]?.messageId)) return false;
    this.messages = [...(overlap < 0 ? page : page.slice(0, overlap)), ...this.messages];
    this.turns = [];
    this.messages.forEach((item, index) => { if (item.role === 'user') this.turns.push(index); });
    return true;
  }
}
