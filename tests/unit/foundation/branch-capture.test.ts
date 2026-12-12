import { expect, it, vi } from 'vitest';
import { branchCapture } from '../../../src/entrypoints/branch-capture';
import type { DirectoryPage } from '../../../src/content/adapters/chatgpt/turn-directory';
import type { ConversationIndex, ConversationSnapshot, MessageRepository, NavigationItem, Result } from '../../../src/shared';

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const conflict = { ok: false, error: { code: 'ORDER_CONFLICT', message: 'Disjoint window' } } as const;
const metadata = { conversationId: 'test-c', title: null, url: 'https://chatgpt.com/c/test-c' };
const row = (messageId: string): NavigationItem => ({ conversationId: 'test-c', messageId, role: 'user',
  preview: messageId, bookmark: null });
const snapshot = (...keys: string[]): ConversationSnapshot => ({
  metadata, messages: keys.map(key => ({ ...row(key), text: key, state: 'final' })), observedAt: 17,
  placement: { kind: 'overlap' }, historyStartReached: false,
});
const index: ConversationIndex = { conversationId: metadata.conversationId, metadata, revision: 1, historyStartReached: true, messageCount: 3,
  items: ['root', 'old', 'old-end'].map(row) };
const page = (keys: string[], before: string | null, tip = 'new-end'): Result<DirectoryPage> =>
  ok({ items: keys.map(row), publicMessageIds: keys, before, tip, owner: 'owner' });

function recovery(first: Result<DirectoryPage>, current: ConversationSnapshot, pages: Result<DirectoryPage>[] = []) {
  const applySnapshot = vi.fn<MessageRepository['applySnapshot']>().mockResolvedValueOnce(conflict).mockResolvedValue(ok(index));
  const read = vi.fn(async () => pages.shift()!);
  const capture = branchCapture({
    repository: { applySnapshot, getIndex: async () => ok(index) },
    adapter: { async *observe() { yield ok(current); } }, observe: () => {},
    head: async () => first, read,
  });
  return { capture, applySnapshot, read };
}

it('repairs only a current page-matched branch, preserving window bodies across an unmounted fork', async () => {
  const live = snapshot('new-end');
  const { capture, applySnapshot, read } = recovery(page(['new-end'], 'cursor'), live,
    [page(['root', 'new'], null), page(['new-end'], 'cursor')]);
  expect(await capture(live)).toEqual(conflict);
  await vi.waitFor(() => expect(applySnapshot).toHaveBeenCalledTimes(2));
  expect(read).toHaveBeenCalledTimes(2);
  expect(applySnapshot.mock.calls[1]?.[0]).toMatchObject({ observedAt: 17, messages: live.messages,
    branchSwitch: { previousMessageId: 'old', nextMessageId: 'new-end', verifiedPath: ['root', 'new', 'new-end'] } });
});

it('leaves the index intact on a changed tip, cursor loop, out-of-order window, or late reply after switching tabs or branches', async () => {
  const live = snapshot('new', 'new-end');
  const head = page(['new', 'new-end'], 'cursor');
  for (const state of [
    recovery(head, live, [page(['root'], 'cursor')]),
    recovery(head, live, [page(['root'], null), page(['new-end'], null, 'other-tip')]),
    recovery(page(['root', 'new-end', 'new'], null), live),
    recovery(page(['root', 'new', 'new-end'], null), snapshot('old')),
    recovery(page(['root', 'old', 'old-end'], null), live),
  ]) {
    expect(await state.capture(live)).toEqual(conflict);
    await new Promise(resolve => setImmediate(resolve));
    expect(state.applySnapshot).toHaveBeenCalledTimes(1);
  }
});

it('continues capturing a new edit while a previous cache repair waits for its account response', async () => {
  const first = snapshot('new'), second = { ...snapshot('other'), observedAt: 18,
    branchSwitch: { previousMessageId: 'new', nextMessageId: 'other' } };
  let reply!: (page: Result<DirectoryPage>) => void;
  const waiting = new Promise<Result<DirectoryPage>>(resolve => { reply = resolve; });
  const applySnapshot = vi.fn<MessageRepository['applySnapshot']>().mockResolvedValueOnce(conflict).mockResolvedValue(ok(index));
  const head = vi.fn(() => waiting);
  const capture = branchCapture({ repository: { applySnapshot, getIndex: async () => ok(index) },
    adapter: { async *observe() { yield ok(first); } }, observe: () => {}, head, read: vi.fn() });
  await capture(first);
  expect(head).toHaveBeenCalledTimes(1);
  expect((await capture(second)).ok).toBe(true);
  reply(page(['root', 'new'], null));
  await new Promise(resolve => setImmediate(resolve));
  expect(applySnapshot.mock.calls.map(([s]) => s)).toEqual([first, second]);
});

it('does not mistake scrolling across the start of a paginated head for a new edit', async () => {
  const live = snapshot('older', 'old', 'old-end');
  const head = vi.fn(async () => page(['old', 'old-end'], 'more', 'old-end'));
  const capture = branchCapture({ repository: { applySnapshot: async () => conflict, getIndex: async () => ok(index) },
    adapter: { async *observe() { yield ok(live); } }, observe: () => {}, head, read: vi.fn() });
  await capture(snapshot('old-end'));
  await new Promise(resolve => setImmediate(resolve));
  head.mockClear();
  expect(await capture(live)).toEqual(conflict);
  await new Promise(resolve => setImmediate(resolve));
  expect(head).toHaveBeenCalledExactlyOnceWith(expect.any(AbortSignal), false);
});

it('recovers a detached branch after a transient failed check without another DOM mutation', async () => {
  const live = { ...snapshot('new'), branchCheck: { previousMessageId: 'old' } };
  const head = vi.fn().mockResolvedValueOnce({ ok: false, error: { code: 'UNAVAILABLE', message: 'offline' } })
    .mockResolvedValue(page(['root', 'new'], null));
  const observe = vi.fn();
  const capture = branchCapture({ repository: { applySnapshot: async () => ok(index), getIndex: async () => ok(index) },
    adapter: { async *observe() { yield ok(snapshot('new')); } }, observe, head, read: vi.fn() });
  vi.useFakeTimers();
  try {
    expect(await capture(live)).toMatchObject({ ok: false, error: { code: 'ORDER_CONFLICT' } });
    expect(observe.mock.lastCall?.[0].branchSwitch).toBeUndefined();
    await vi.advanceTimersByTimeAsync(3000);
    expect(observe.mock.lastCall?.[0].branchSwitch).toMatchObject({ previousMessageId: 'old',
      nextMessageId: 'new', verifiedPath: ['root', 'new'] });
    expect(head).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); }
});

it('holds an unanchored native selection until the page excludes the old ID, including public cards without previews', async () => {
  const live = { ...snapshot('new'), branchCheck: { previousMessageId: 'old' } };
  const applySnapshot = vi.fn<MessageRepository['applySnapshot']>().mockResolvedValue(ok(index));
  const head = vi.fn()
    .mockResolvedValueOnce(ok({ items: [row('root')], publicMessageIds: ['root', 'old'], before: null, tip: 'old', owner: 'owner' }))
    .mockResolvedValue(page(['root', 'new'], null));
  const observe = vi.fn();
  const capture = branchCapture({ repository: { applySnapshot, getIndex: async () => ok(index) },
    adapter: { async *observe() { yield ok(snapshot('new')); } }, observe, head, read: vi.fn() });
  vi.useFakeTimers();
  try {
    expect(await capture(live)).toEqual(expect.objectContaining({ ok: false }));
    await vi.advanceTimersByTimeAsync(400);
    await capture({ ...snapshot('new'), observedAt: 18 });
    expect(applySnapshot).not.toHaveBeenCalled();
    expect(head).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(650);
    expect(applySnapshot).toHaveBeenCalledTimes(1);
    expect(observe.mock.lastCall?.[0].branchSwitch).toEqual({
      previousMessageId: 'old', nextMessageId: 'new', verifiedPath: ['root', 'new'],
    });
  } finally { vi.useRealTimers(); }
});
