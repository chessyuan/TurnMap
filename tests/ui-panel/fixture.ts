import {
  DEFAULT_SETTINGS, type Bookmark, type BookmarkUpdate, type ConversationIndex, type IndexStatus,
  type MessageRef, type NavigationItem, type PanelServices, type Result, type SearchPage, type SearchQuery, type TurnMapSettings,
} from '../../src/shared';
import { mountPanel } from '../../src/content/ui/panel';

const ok = <T>(value: T): Result<T> => ({ ok: true, value });

/** Test-only feed with observable cancellation and a retained initial value. */
class Feed<T> {
  private version = 0;
  private readonly listeners = new Set<() => void>();
  readers = 0;
  constructor(public value: T) {}

  publish(value: T) {
    this.value = value;
    this.version++;
    for (const wake of [...this.listeners]) wake();
  }

  async *watch(signal: AbortSignal) {
    this.readers++;
    let seen = -1;
    try {
      while (!signal.aborted) {
        if (seen !== this.version) { seen = this.version; yield this.value; continue; }
        await new Promise<void>(resolve => {
          const wake = () => { this.listeners.delete(wake); signal.removeEventListener('abort', wake); resolve(); };
          this.listeners.add(wake);
          signal.addEventListener('abort', wake, { once: true });
        });
      }
    } finally { this.readers--; }
  }
}

export function seed(conversationId = 'panel-fixture', extra = 0): ConversationIndex {
  const item = (messageId: string, role: NavigationItem['role'], preview: string): NavigationItem =>
    ({ conversationId, messageId, role, preview, bookmark: null });
  const items: NavigationItem[] = [
    item('q1', 'user', '如何安排发布？'),
    { ...item('a1', 'assistant', '发布方案'), headings: [
      { id: 'plan', level: 2, text: '实施步骤' }, { id: 'check', level: 3, text: '验收清单' },
      { id: 'check-again', level: 2, text: '验收清单' },
    ] },
    item('q2', 'user', '有哪些风险？'),
    { ...item('a2', 'assistant', '风险说明'), headings: [{ id: 'risk', level: 2, text: '监控告警' }] },
  ];
  for (let i = 0; i < extra; i++) items.push(item('extra-' + i, 'user', '问题 ' + (i + 1)));
  return {
    conversationId, metadata: { conversationId, title: '开发会话', url: 'https://chatgpt.com/c/' + conversationId },
    items, revision: 7, messageCount: items.length, historyStartReached: false, bookmarks: [],
    topics: [
      { conversationId, id: 'release', title: '发布', messageIds: ['q1', 'a1', 'a2'] },
      { conversationId, id: 'risks', title: '风险', messageIds: ['q2', 'a2'] },
    ],
  };
}

export function fixture(root: ShadowRoot, conversationId = 'panel-fixture', extra = 0, legacy = false) {
  let index = seed(conversationId, extra);
  const indices = new Feed<Result<ConversationIndex | null>>(ok(index));
  const reading = new Feed<Result<MessageRef | null>>(ok(null));
  const lifetime = new AbortController();
  const requests: SearchQuery[] = [];
  const replies: ((result: Result<SearchPage>) => void)[] = [];
  const jumps: MessageRef[] = [];
  const puts: { target: MessageRef; update: BookmarkUpdate }[] = [];
  const removes: MessageRef[] = [];
  const renames: { id: string; title: string }[] = [];
  const moves: { ids: readonly string[]; revision: number }[] = [];
  const options: { calls: Parameters<NonNullable<PanelServices['openOptions']>>[]; result: Result<void> | Error } = {
    calls: [], result: ok(undefined),
  };
  let preferences = DEFAULT_SETTINGS;
  const writes: ((success: boolean) => void)[] = [];
  const ack = <T>(value: T) => new Promise<Result<T>>(resolve => {
    writes.push(success => resolve(success ? ok(value) : { ok: false, error: { code: 'ORDER_CONFLICT', message: '数据已变更，请重试。' } }));
  });
  const repository: PanelServices['repository'] = {
    watchIndex: (_id, signal) => indices.watch(signal),
    putBookmark(target, note) {
      puts.push({ target, update: { note } });
      return ack<Bookmark>({ ...target, note, createdAt: 1, updatedAt: 2 });
    },
    removeBookmark(target) { removes.push(target); return ack(undefined); },
    ...(!legacy && {
      putBookmarkDetails(target: MessageRef, update: BookmarkUpdate) {
        puts.push({ target, update });
        return ack<Bookmark>({ ...target, note: update.note ?? '', tags: update.tags ?? [], createdAt: 1, updatedAt: 2 });
      },
      renameTopic(_id: string, id: string, title: string) { renames.push({ id, title }); return ack(index); },
      reorderTopics(_id: string, ids: readonly string[], revision: number) { moves.push({ ids, revision }); return ack(index); },
    }),
  };
  const services: PanelServices = {
    repository,
    ...(!legacy && { openOptions: async (...args: Parameters<NonNullable<PanelServices['openOptions']>>) => {
      options.calls.push(args);
      if (options.result instanceof Error) throw options.result;
      return options.result;
    } }),
    navigation: {
      async locate(target) { jumps.push(target); return ok(undefined); },
      async *backfill(): AsyncIterable<IndexStatus> {
        yield { conversationId, phase: 'partial', steps: 1, index, reason: 'stalled' };
      },
      ...(!legacy && { supportsHeadingTargets: true as const,
        watchReading: (_: string, signal: AbortSignal) => reading.watch(signal) }),
    },
    search: { search(query) {
      requests.push(query);
      return new Promise(resolve => replies.push(resolve));
    } },
  };
  const controller = mountPanel(root, conversationId, services, lifetime.signal);
  if (!controller) throw new Error('Expected a controller for a live panel');
  return {
    requests, jumps, puts, removes, renames, moves, writes, indices, reading, services, root, lifetime, controller, options,
    setPreferences(patch: Partial<TurnMapSettings>) {
      preferences = { ...preferences, ...patch };
      controller.setPreferences(preferences);
    },
    get index() { return index; },
    publish(patch: Partial<ConversationIndex>) { index = { ...index, revision: index.revision + 1, ...patch }; indices.publish(ok(index)); },
    reply(call: number, result: Result<SearchPage>) { replies[call]!(result); },
  };
}
