import { expect, it, vi } from 'vitest';
import { mountRail } from '../../src/content/ui/rail';
import type { MessageRepository, NavigationItem, NavigationService, TurnDirectory } from '../../src/shared';

function host() {
  const element = document.createElement('div');
  document.body.append(element);
  return element.attachShadow({ mode: 'open' });
}

it('does not insert UI or subscribe when the conversation already ended', () => {
  const root = host();
  const scope = new AbortController();
  scope.abort();
  const watchIndex = vi.fn<MessageRepository['watchIndex']>();
  const watchReading = vi.fn<NonNullable<NavigationService['watchReading']>>();
  mountRail(root, 'c', { repository: { watchIndex }, navigation: { locate: vi.fn(), watchReading } }, scope.signal);
  expect(root.childElementCount).toBe(0);
  expect(watchIndex).not.toHaveBeenCalled();
  expect(watchReading).not.toHaveBeenCalled();
});

it('reports an index failure without rendering provider message text or leaving UI after abort', async () => {
  const root = host();
  const scope = new AbortController();
  const watchIndex: MessageRepository['watchIndex'] = async function* () {
    yield { ok: false, error: { code: 'STORAGE_FAILED', message: '<private-fixture-text>' } };
  };
  mountRail(root, 'c', { repository: { watchIndex }, navigation: { locate: vi.fn() } }, scope.signal);
  try {
    await vi.waitFor(() => expect(root.querySelector('[role="status"]')?.textContent).toBe('暂时无法读取消息索引'));
    expect(root.textContent).not.toContain('private-fixture-text');
  } finally {
    scope.abort();
  }
  expect(root.childElementCount).toBe(0);
});

it('keeps an assistant-only conversation quiet', async () => {
  const root = host();
  const scope = new AbortController();
  let consumed = false;
  const watchIndex: MessageRepository['watchIndex'] = async function* () {
    yield { ok: true, value: {
      conversationId: 'c', metadata: { conversationId: 'c', title: null, url: 'https://turnmap.example/c' },
      revision: 1, messageCount: 1, historyStartReached: false,
      items: [{ conversationId: 'c', messageId: 'a', role: 'assistant', preview: 'test answer', bookmark: null }],
    } };
    consumed = true;
  };
  mountRail(root, 'c', { repository: { watchIndex }, navigation: { locate: vi.fn() } }, scope.signal);
  try {
    await vi.waitFor(() => expect(consumed).toBe(true));
    expect(root.querySelector('nav')?.hidden).toBe(true);
    expect(root.querySelectorAll('[role="option"]')).toHaveLength(0);
  } finally {
    scope.abort();
  }
});

it('cancels before the progress delay when the directory alone publishes a replacement branch', async () => {
  vi.useFakeTimers();
  const root = host();
  const scope = new AbortController();
  const question = (messageId: string): NavigationItem => ({ conversationId: 'c', messageId, role: 'user', preview: messageId, bookmark: null });
  let items = [question('old')];
  let publish!: () => void;
  let finish!: () => void;
  const directory: TurnDirectory = { get items() { return items; }, hasMore: false, loading: false, error: null, batchSize: 10,
    messagesWith: () => items, loadMore() {}, subscribe(listener) { publish = listener; return () => {}; } };
  const locate = vi.fn<NavigationService['locate']>(() => new Promise(resolve => { finish = () => resolve({ ok: true, value: undefined }); }));
  try {
    mountRail(root, 'c', { directory, navigation: { locate, messageLink: ref => 'https://turnmap.example/#' + ref.messageId },
      repository: { async *watchIndex() { yield { ok: true, value: null }; } } }, scope.signal);
    publish();
    const list = root.querySelector('[role=listbox]')!;
    for (const key of ['Home', 'Enter']) list.dispatchEvent(new KeyboardEvent('keydown', { key }));
    expect(locate.mock.calls[0]?.[0].messageId).toBe('old');
    items = [question('other')]; publish();
    expect(locate.mock.calls[0]?.[1]?.aborted).toBe(true);
    items = [question('old')]; publish();
    await vi.advanceTimersByTimeAsync(750);
    expect(root.querySelector('[role=status]')?.textContent).toBe('');
    finish();
    await Promise.resolve();
    expect(root.querySelector('[role=status] a')).toBeNull();
  } finally { scope.abort(); vi.useRealTimers(); }
});
