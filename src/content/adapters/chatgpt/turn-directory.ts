import type { ConversationSnapshot, NavigationItem, Result, TurnDirectory } from '../../../shared';
import { messagePreview } from '../../../shared/indexing/text';
import { silentRefresh } from './directory-refresh';

export interface DirectoryPage {
  items: readonly NavigationItem[];
  /** All verified public IDs on this page, also when the optional text preview is unavailable. */
  readonly publicMessageIds?: readonly string[];
  readonly fullGraph?: boolean;
  before: string | null;
  tip: string | null;
  owner: string | null;
}

type ReadPage = (id: string, before: string | null, size: number, owner: string | null,
  signal: AbortSignal) => Promise<Result<DirectoryPage>>;

function afterMessage(rows: readonly NavigationItem[], id: string, placement?: ConversationSnapshot['placement']) {
  const at = rows.findIndex(row => row.messageId === id);
  if (at >= 0) return rows.slice(at + 1);
  return placement?.kind === 'after' && placement.anchorId === id ? rows : [];
}

/** Join two ordered windows at shared IDs without guessing the order of two independent gaps. */
function joinWindows(known: readonly NavigationItem[], incoming: readonly NavigationItem[]) {
  const positions = new Map(known.map((row, i) => [row.messageId, i]));
  const joined: NavigationItem[] = [];
  let from = 0, cursor = 0, matches = 0;
  for (let i = 0; i < incoming.length; i++) {
    const index = positions.get(incoming[i]!.messageId);
    if (index === undefined) continue;
    if (index < from || index > from && i > cursor) return null;
    joined.push(...known.slice(from, index), ...incoming.slice(cursor, i), known[index]!);
    from = index + 1; cursor = i + 1; matches++;
  }
  if (!matches || from < known.length && cursor < incoming.length) return null;
  return joined.concat(known.slice(from), incoming.slice(cursor));
}

function prependPage(known: readonly NavigationItem[], page: readonly NavigationItem[]) {
  const ids = new Set(known.map(row => row.messageId));
  const overlap = page.findIndex(item => ids.has(item.messageId));
  if (overlap >= 0 && page.slice(overlap).some((item, i) => item.messageId !== known[i]?.messageId)) return null;
  return [...(overlap < 0 ? page : page.slice(0, overlap)), ...known];
}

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
  private request: AbortController | undefined;
  private lastObservation = -Infinity;
  private lastWindow: readonly NavigationItem[] = [];
  private beforeHead: readonly NavigationItem[] = [];
  private activeSuffix: Set<string> | undefined;
  private pendingCheck: string | undefined;
  private verifiedOrder: Map<string, number> | undefined;
  private retired = new Set<string>();
  private verifyPage = false;
  private started = false;
  private alternatives = new Map<string, readonly string[]>();
  private returning: readonly string[] | undefined;
  private unverified: readonly NavigationItem[] = [];
  private streaming = new Set<string>();
  private waitingForHead = false;
  private delayedReads = 0;
  private checkedOnActivity = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private refresh: ReturnType<typeof silentRefresh> | undefined;

  constructor(private readonly id: string, public batchSize: number, private readonly life: AbortSignal,
    private readonly read: ReadPage) {
    life.addEventListener('abort', () => this.clearTimer(), { once: true });
  }

  get hasMore() { return this.next !== null || this.goal < this.turns.length; }
  has(id: string) { return this.published.has(id); }

  /** A target can be indexed by itself, with all mounted neighbors known only to the directory. */
  seekOrder(local: readonly NavigationItem[]): readonly NavigationItem[] {
    if (!this.messages.length) return this.messagesWith(local);
    if (this.activeSuffix || this.pendingCheck || !local.length) return this.messages;
    return joinWindows(this.messages, local) ?? this.messages;
  }

  /** Use confirmed branch order, while retaining edits and new messages observed by the page. */
  messagesWith(local: readonly NavigationItem[]): readonly NavigationItem[] {
    if (!this.messages.length && this.beforeHead.length && !this.pendingCheck && !this.activeSuffix) {
      return !local.length ? this.beforeHead : joinWindows(this.beforeHead, local) ?? this.beforeHead;
    }
    if (!this.items.length) return this.activeSuffix || this.pendingCheck ? [] : local;
    const byId = new Map(local.map(item => [item.messageId, item]));
    const result = this.items.map(item => byId.get(item.messageId) ?? item);
    if (this.activeSuffix || this.pendingCheck) return result;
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

  /** Receives the very same ordered DOM window as capture. Only a witnessed fork can cut a cached suffix. */
  observeSnapshot(snapshot: ConversationSnapshot): void {
    if (this.life.aborted || snapshot.metadata.conversationId !== this.id || snapshot.observedAt <= this.lastObservation ||
      snapshot.messages.some(row => row.conversationId !== this.id)) return;
    this.lastObservation = snapshot.observedAt;
    if (!snapshot.messages.length) return;
    if (snapshot.branchCheck && !snapshot.branchSwitch) {
      this.pendingCheck = snapshot.branchCheck.previousMessageId;
      this.beforeHead = [];
      this.cancelReads();
      this.notify();
      return;
    }
    if (this.pendingCheck && !snapshot.branchSwitch) {
      const current = this.messages.length ? this.messages : this.lastWindow;
      const order = new Map(current.map((row, index) => [row.messageId, index]));
      let prior = -1;
      if (!snapshot.messages.some(row => row.messageId === this.pendingCheck) || !snapshot.messages.every(row => {
        const index = order.get(row.messageId);
        if (index === undefined || index <= prior) return false;
        prior = index; return true;
      })) return;
      this.pendingCheck = undefined;
    }
    let activity = snapshot.messages.some(row => row.state === 'final' && this.streaming.has(row.messageId));
    this.streaming = new Set(snapshot.messages.filter(row => row.state === 'streaming').map(row => row.messageId));
    const rows: NavigationItem[] = snapshot.messages.map(row => ({ conversationId: this.id, messageId: row.messageId,
      role: row.role, preview: messagePreview(row.text), bookmark: null, ...(row.headings ? { headings: row.headings } : {}) }));
    const fork = snapshot.branchSwitch;
    if (fork) {
      const pivot = rows.findIndex(row => row.messageId === fork.nextMessageId);
      if (pivot < 0 || rows.some(row => row.messageId === fork.previousMessageId)) return;
      this.beforeHead = [];
      const prior = this.messages.length ? this.messages : this.lastWindow;
      const old = prior.findIndex(row => row.messageId === fork.previousMessageId);
      const previous = prior.findIndex(row => row.messageId === fork.predecessorId);
      const cut = fork.predecessorId === null ? 0 : old >= 0 ? old : previous >= 0 ? previous + 1 : -1;
      let current: NavigationItem[];
      if (fork.verifiedPath !== undefined) {
        const order = new Map(fork.verifiedPath.map((id, index) => [id, index]));
        let last = -1;
        if (order.size !== fork.verifiedPath.length || order.has(fork.previousMessageId) || !rows.every(row => {
          const index = order.get(row.messageId);
          if (index === undefined || index <= last) return false;
          last = index; return true;
        })) return;
        this.verifiedOrder = order;
        current = this.projectKnown([...prior, ...this.lastWindow, ...rows], order);
        this.retired = new Set(prior.filter(row => !order.has(row.messageId)).map(row => row.messageId));
        this.retired.add(fork.previousMessageId);
        this.activeSuffix = new Set(fork.verifiedPath.slice(order.get(fork.nextMessageId)!));
        this.returning = undefined;
      } else {
        this.verifiedOrder = undefined;
        const knownPrefix = cut < 0 ? [] : prior.slice(0, cut);
        const visiblePrefix = rows.slice(0, pivot);
        const prefix = joinWindows(knownPrefix, visiblePrefix) ?? (knownPrefix.length ? knownPrefix : visiblePrefix);
        const suffix = rows.slice(pivot);
        current = [...prefix, ...suffix];
        // Cache previously confirmed sibling IDs only. A repair witness may be a distant descendant.
        this.alternatives.set(fork.previousMessageId, old >= 0 ? prior.slice(old).map(row => row.messageId) : []);
        this.returning = this.alternatives.get(fork.nextMessageId);
        this.retired = new Set([fork.previousMessageId, ...(cut >= 0 ? prior.slice(cut).map(row => row.messageId) : [])]);
        for (const row of rows) this.retired.delete(row.messageId);
        this.activeSuffix = new Set(suffix.map(row => row.messageId));
      }
      this.pendingCheck = undefined;
      this.cancelReads();
      this.error = null;
      this.checkedOnActivity = false;
      this.delayedReads = 0;
      this.resetCursor();
      this.goal = Math.max(this.items.filter(row => row.role === 'user').length, this.batchSize);
      this.replace(current);
      this.publish();
      this.notify();
      if (this.started) void this.fill(true);
    } else if (!this.messages.length) {
      const previous = this.beforeHead;
      if (snapshot.placement.kind === 'after' && previous.at(-1)?.messageId === snapshot.placement.anchorId) {
        this.beforeHead = [...previous, ...rows];
      } else if (snapshot.placement.kind === 'before' && previous[0]?.messageId === snapshot.placement.anchorId) {
        this.beforeHead = [...rows, ...previous];
      } else this.beforeHead = joinWindows(rows, previous) ?? rows;
      if (this.beforeHead.length !== previous.length || this.beforeHead.some((row, i) => {
        const old = previous[i]!;
        return row.messageId !== old.messageId || row.preview !== old.preview || row.role !== old.role;
      })) {
        this.publish();
        this.notify();
      }
    } else if (!rows.some(row => this.retired.has(row.messageId))) {
      const added = this.extendFromDom(rows, snapshot.placement);
      if (added !== undefined) {
        activity ||= added > 0;
        this.publish();
        this.notify();
      }
    }
    const latest = rows.filter(row => row.role === 'user').at(-1)?.messageId;
    if (latest && !this.published.has(latest) && !this.retired.has(latest) &&
        !this.lastWindow.some(row => row.messageId === latest)) this.refresh?.soon();
    this.lastWindow = rows;
    if (activity && this.waitingForHead && !this.loading && !this.checkedOnActivity) {
      this.checkedOnActivity = true;
      this.refreshHead();
    }
  }

  private extendFromDom(rows: readonly NavigationItem[], placement?: ConversationSnapshot['placement']) {
    const tail = this.messages.at(-1)?.messageId;
    if (!tail || rows.at(-1)?.messageId === tail) return;
    let prefix = this.messages;
    let appended = afterMessage(rows, tail, placement);
    if (!appended.length) {
      // One rendered assistant unit can represent several account messages and carry a different final ID.
      // Only this active DOM window (possibly joined at its previous visible tail) can attest a follow-up.
      const question = this.turns.at(-1);
      if (question === undefined) return;
      const id = this.messages[question]!.messageId;
      let mounted = rows;
      if (!rows.some(row => row.messageId === id)) {
        const prior = this.lastWindow.at(-1)?.messageId;
        if (!prior || !this.lastWindow.some(row => row.messageId === id)) return;
        const extension = afterMessage(rows, prior, placement);
        if (!extension.length) return;
        mounted = [...this.lastWindow, ...extension];
      }
      const anchor = mounted.findIndex(row => row.messageId === id);
      const next = mounted.findIndex((row, i) => i > anchor && row.role === 'user');
      if (next < 0) return;
      const inAccount = this.messages.slice(question + 1);
      const onPage = mounted.slice(anchor + 1, next);
      const answers = onPage.length ? joinWindows(onPage, inAccount) ?? onPage : inAccount;
      prefix = this.messages.slice(0, question + 1).concat(answers);
      appended = mounted.slice(next);
    }
    const known = new Set(this.messages.map(row => row.messageId));
    if (appended.some(row => known.has(row.messageId) || this.retired.has(row.messageId))) return;
    for (const row of appended) {
      this.activeSuffix?.add(row.messageId);
      if (this.verifiedOrder && !this.verifiedOrder.has(row.messageId)) this.verifiedOrder.set(row.messageId, this.verifiedOrder.size);
    }
    this.replace([...prefix, ...appended]);
    const users = appended.filter(row => row.role === 'user').length;
    this.goal += users;
    return users;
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
    if (this.turns.length > this.goal || this.next !== null && (!this.activeSuffix || this.turns.length > 0)) {
      // The leading answer of a split page belongs to a question on an older page.
      start = this.turns[Math.max(0, this.turns.length - this.goal)] ?? this.messages.length;
    }
    this.items = this.messages.length ? this.messages.slice(start) : this.beforeHead;
    this.published = new Set(this.items.map(item => item.messageId));
  }

  setBatchSize(size: number) {
    if (this.batchSize === size) return;
    this.batchSize = size;
    if (this.error) this.goal = Math.min(this.goal, this.turns.length) + size;
    // An existing window stays open. The next click uses the newly saved batch size.
    this.notify();
  }

  start() { if (!this.started) this.loadMore(); }

  setSilentRefresh(doc: Document, enabled: boolean) {
    if (this.life.aborted || enabled === !!this.refresh) return;
    this.refresh?.stop();
    this.refresh = enabled ? silentRefresh(doc, this.life, signal => this.checkRecent(signal)) : undefined;
    if (this.started) this.refresh?.soon();
  }

  private async checkRecent(signal: AbortSignal) {
    if (!this.started || this.loading || this.pendingCheck || this.verifyPage || this.restart) return;
    // Even a one-turn batch needs an earlier question to prove the join.
    const size = this.messages.length ? Math.max(3, Math.min(15, this.batchSize)) : this.batchSize;
    const result = await this.read(this.id, null, size, null, signal);
    if (signal.aborted || !result.ok) return result;
    const { items, before, tip, owner } = result.value;
    if (!items.length || this.owner && owner !== this.owner ||
        items.some(item => item.conversationId !== this.id || this.retired.has(item.messageId)) ||
        new Set(items.map(item => item.messageId)).size !== items.length) return result;

    if (!this.messages.length) {
      if (this.beforeHead.length && !joinWindows(items, this.beforeHead)) return result;
      if (!this.accept(items, before, result.value.publicMessageIds)) return result;
      this.goal = Math.max(this.goal, this.batchSize);
      this.next = before;
      if (before) this.used.add(before);
      this.error = null;
    } else {
      // Only advance from the actual current tail. A slower response or a sibling from
      // another tab must never replace a live suffix or change the older-page cursor.
      const last = this.messages.at(-1)!;
      const anchor = items.findIndex(row => row.messageId === last.messageId);
      if (anchor < 0) return result;
      const joined = joinWindows(this.messages, items.slice(0, anchor + 1));
      if (!joined) return result;
      if (anchor === items.length - 1) {
        this.tip = tip ?? this.tip;
        return result;
      }
      if (this.extendFromDom(items) === undefined) return result;
    }
    this.tip = tip ?? this.tip;
    this.owner ??= owner;
    this.publish();
    this.notify();
    return result;
  }

  private clearTimer() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private cancelReads() {
    this.refresh?.cancel();
    this.request?.abort();
    this.request = undefined;
    this.loading = this.waitingForHead = false;
    this.clearTimer();
  }

  private projectKnown(rows: readonly NavigationItem[], path: ReadonlyMap<string, number>) {
    const byId = new Map(rows.map(row => [row.messageId, row]));
    const ordered: NavigationItem[] = [];
    for (const id of path.keys()) {
      const item = byId.get(id);
      if (item) ordered.push(item);
    }
    return ordered;
  }

  private resetCursor() {
    this.restart = false;
    this.next = undefined;
    this.tip = this.owner = null;
    this.verifyPage = !!this.activeSuffix;
    this.used.clear();
    this.unverified = [];
  }

  private refreshHead() {
    this.clearTimer();
    if (this.loading || this.life.aborted || !this.verifyPage) return;
    this.resetCursor();
    void this.fill(true);
  }

  private scheduleHead() {
    this.waitingForHead = true;
    if (this.delayedReads >= 2 || this.timer !== undefined || this.life.aborted) return;
    const delay = this.delayedReads === 0 ? 800 : 3_000;
    this.timer = setTimeout(() => {
      this.delayedReads++;
      this.refreshHead();
    }, delay);
  }

  loadMore() {
    if (this.pendingCheck || this.loading || this.life.aborted || !this.hasMore) return;
    this.clearTimer();
    this.started = true;
    if (!this.error && !this.verifyPage) this.goal = Math.min(this.goal, this.turns.length) + this.batchSize;
    if (this.restart) {
      if (!this.activeSuffix) this.replace([]);
      this.resetCursor();
      if (!this.activeSuffix) this.goal = this.batchSize;
    }
    void this.fill();
  }

  private async fill(automatic = false) {
    this.refresh?.cancel();
    let lastPage: Result<DirectoryPage> | undefined;
    const request = new AbortController();
    this.request = request;
    const abort = () => request.abort();
    this.life.addEventListener('abort', abort, { once: true });
    const signal = request.signal;
    this.loading = true;
    this.error = null;
    this.notify();
    try {
      // Every useful page adds a turn toward this click's goal. Also bound pages containing only tools.
      let emptyPages = 0;
      while ((this.verifyPage || this.turns.length < this.goal) && this.next !== null) {
        if (emptyPages === 3) { this.error = '连续三页没有更早的提问，可继续加载。'; break; }
        const count = this.turns.length;
        const size = this.verifyPage ? this.batchSize : Math.min(this.batchSize, this.goal - this.turns.length);
        const page = await this.read(this.id, this.next ?? null, size, this.owner, signal);
        if (signal.aborted) return;
        lastPage = page;
        if (!page.ok) {
          this.waitingForHead = false;
          this.clearTimer();
          this.error = page.error.message;
          this.restart = page.error.code === 'STALE_CURSOR';
          break;
        }
        const { items, before, tip, owner } = page.value;
        const sameBranch = !(before && this.used.has(before) || this.tip && tip && this.tip !== tip ||
          this.owner && owner && this.owner !== owner);
        const accepted = sameBranch ? this.accept(items, before, page.value.publicMessageIds) : false;
        if (!accepted) {
          if (this.verifyPage && sameBranch) {
            if (!automatic) this.error = '已显示当前分支，账号目录尚未同步，可稍后加载。';
            this.scheduleHead();
          } else this.error = '对话分支或分页已变化，可重新读取目录。';
          this.restart = true;
          break;
        }
        if (before) this.used.add(before);
        this.next = before;
        this.tip ??= tip;
        this.owner ??= owner;
        if (accepted === 'pending') {
          // A reselected sibling can have an arbitrarily long active tail. Its cursor chain proves which latest
          // page belongs to this selection. A new edit with an unknown server tip waits for an explicit retry.
          if (this.returning !== undefined) {
            emptyPages = items.length ? 0 : emptyPages + 1;
            continue;
          }
          if (!automatic) this.error = '最新目录页尚未到达已切换的消息位置，可继续向前核对。';
          this.scheduleHead();
          break;
        }
        this.waitingForHead = false;
        this.clearTimer();
        this.verifyPage = false;
        this.verifiedOrder = undefined;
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
      this.life.removeEventListener('abort', abort);
      if (this.request === request) {
        this.request = undefined;
        this.loading = false;
        this.refresh?.completed(lastPage);
        if (lastPage?.ok && this.lastWindow.some(row => row.role === 'user' && !this.published.has(row.messageId))) {
          this.refresh?.soon();
        }
        this.notify();
      }
    }
  }

  private accept(page: readonly NavigationItem[], before: string | null, publicIds?: readonly string[]) {
    const ids = new Set(page.map(item => item.messageId));
    if (ids.size !== page.length || page.some(item => item.conversationId !== this.id || this.retired.has(item.messageId))) return false;
    if (this.verifiedOrder) {
      const keys = publicIds ?? [...ids];
      let previous = -1;
      for (const id of keys) {
        const index = this.verifiedOrder.get(id);
        if (index === undefined || index <= previous) return false;
        previous = index;
      }
      if (!keys.some(id => this.activeSuffix?.has(id))) return false;
      this.replace(this.projectKnown([...page, ...this.messages], this.verifiedOrder));
      return true;
    }
    if (this.verifyPage) {
      const collected = prependPage(this.unverified, page);
      if (!collected) return false;
      const known = new Set(this.messages.map(row => row.messageId));
      let joined = page.some(row => this.activeSuffix?.has(row.messageId)) ? joinWindows(this.messages, collected) : null;
      if (!joined && this.returning?.length && this.activeSuffix) {
        // The selected DOM window may be older than the first server page. A known descendant connects the
        // two only if every currently witnessed descendant still agrees with the previously observed path.
        const order = new Map(this.returning.map((id, i) => [id, i]));
        let last = -1;
        const agrees = [...this.activeSuffix].every(id => {
          const pos = order.get(id);
          if (pos === undefined || pos <= last) return false;
          last = pos;
          return true;
        });
        if (agrees && !collected.some(row => known.has(row.messageId)) &&
          collected.some(row => (order.get(row.messageId) ?? -1) > last)) joined = collected;
      }
      if (!joined) {
        if (before === null || page.some(row => known.has(row.messageId))) return false;
        this.unverified = collected;
        return 'pending';
      }
      this.unverified = [];
      this.replace(joined);
      return true;
    }
    const rows = prependPage(this.messages, page) ?? (this.activeSuffix ? joinWindows(this.messages, page) : null);
    if (!rows) return false;
    this.replace(rows);
    if (rows.length && this.beforeHead.length) {
      this.extendFromDom(this.beforeHead);
      this.beforeHead = [];
    }
    return true;
  }

  private replace(rows: readonly NavigationItem[]) {
    this.messages = rows;
    this.turns = [];
    this.messages.forEach((item, index) => { if (item.role === 'user') this.turns.push(index); });
  }
}
