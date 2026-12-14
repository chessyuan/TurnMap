import { expect, it, vi } from 'vitest';
import { ConversationDirectory, type DirectoryPage } from '../../src/content/adapters/chatgpt/turn-directory';
import { branchRecords, directoryItems } from '../../src/content/adapters/chatgpt/transcript';
import type { ConversationSnapshot, NavigationItem, Result } from '../../src/shared';

const item = (n: number, role: 'user' | 'assistant' = 'user'): NavigationItem =>
  ({ conversationId: 'c', messageId: role + n, role, preview: '同名', bookmark: null });
const ok = (items: NavigationItem[], before: string | null, tip = 'tip'): Result<DirectoryPage> =>
  ({ ok: true, value: { items, before, tip, owner: null } });
const ids = (directory: ConversationDirectory) => directory.items.map(row => row.messageId);
async function settle(directory: ConversationDirectory) {
  await vi.waitFor(() => { expect(directory.loading).toBe(false); }, { timeout: 1000, interval: 5 });
}

function view(order: NavigationItem[], stamp: number, branchSwitch?: ConversationSnapshot['branchSwitch']): ConversationSnapshot {
  return { metadata: { conversationId: 'c', url: 'https://chatgpt.com/c/c', title: null }, observedAt: stamp,
    messages: order.map(row => ({ ...row, text: row.preview, state: 'final' })),
    placement: { kind: 'overlap' }, historyStartReached: false, ...(branchSwitch ? { branchSwitch } : {}) };
}

it('holds a branch check apart from the local tail until the complete public path confirms the mounted descendants', async () => {
  const old = [item(1), item(99), item(2), item(98), item(3)];
  const observed = [item(8), item(10)], active = [item(1), item(2), item(8), item(9), item(10)];
  let server = old;
  const d = new ConversationDirectory('c', 8, new AbortController().signal, async () => ok(server, null));
  d.start(); await settle(d);
  d.observeSnapshot({ ...view([item(3), ...observed], 1), branchCheck: { previousMessageId: 'user99' } });
  d.observeSnapshot(view([item(3), ...observed, item(11)], 2));
  expect(ids(d)).toEqual(old.map(x => x.messageId));
  expect(d.messagesWith([...old, ...observed, item(11)]).map(x => x.messageId)).toEqual(old.map(x => x.messageId));
  server = active;
  const verifiedPath = active.map(x => x.messageId);
  d.observeSnapshot(view(observed, 3, { previousMessageId: 'user98', nextMessageId: 'user10', verifiedPath }));
  // The mounted witness comes after the actual fork. The old cached prefix contains user99 outside the verified path.
  expect(ids(d)).toEqual(['user1','user2','user8','user10']);
  await settle(d);
  expect(ids(d)).toEqual(verifiedPath);
  expect(d.has('user99')).toBe(false);
});

it('cuts the old directory at the selected sibling, ignores the old cursor response and follows consecutive new turns', async () => {
  const older = [item(1), item(1, 'assistant')], old = [item(2), item(2, 'assistant'), item(3), item(3, 'assistant')];
  const fresh = [item(20), item(20, 'assistant')], append = [item(21), item(21, 'assistant')];
  let finish!: (page: Result<DirectoryPage>) => void;
  const read = vi.fn<() => Promise<Result<DirectoryPage>>>()
    .mockResolvedValueOnce(ok([...older, ...old], 'old-cursor'))
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(ok([...older, ...old], null))
    .mockResolvedValueOnce(ok([item(0), ...older, ...fresh, ...append], null, 'new-tip'));
  const d = new ConversationDirectory('c', 3, new AbortController().signal, read);
  d.start(); await settle(d);
  d.loadMore();
  d.observeSnapshot(view([...older, ...fresh], 10, { previousMessageId: 'user2', nextMessageId: 'user20', predecessorId: 'assistant1' }));
  expect(ids(d)).toEqual([...older, ...fresh].map(x => x.messageId));
  expect(d.has('user3')).toBe(false);
  finish(ok([item(-1), ...older, ...old], null));
  await Promise.resolve();
  expect(ids(d)).toEqual([...older, ...fresh].map(x => x.messageId));
  d.observeSnapshot(view([...fresh, ...append], 11));
  expect(d.messagesWith([...older, ...old]).map(x => x.messageId)).toEqual([...older, ...fresh, ...append].map(x => x.messageId));
  // A historical viewport that only shows the prefix cannot truncate the active suffix.
  d.observeSnapshot(view(older, 12));
  expect(d.has('user21')).toBe(true);
  await settle(d);
  expect(d.error).toBeNull();
  expect(d.has('user2')).toBe(false);
  d.loadMore(); await settle(d);
  expect(d.error).toBeNull();
  expect(ids(d)).toEqual([item(0), ...older, ...fresh, ...append].map(x => x.messageId));
  expect(read.mock.calls.map(call => (call as unknown[])[1])).toEqual([null, 'old-cursor', null, null]);
  d.observeSnapshot(view([...older, ...old], 13, { previousMessageId: 'user20', nextMessageId: 'user2', predecessorId: 'assistant1' }));
  expect(ids(d)).toEqual([item(0), ...older, ...old].map(x => x.messageId));
  expect(d.has('user20')).toBe(false);
});

it('replaces the first question while its original account page is pending', async () => {
  let finish!: (page: Result<DirectoryPage>) => void;
  const fresh = [item(7), item(7, 'assistant')];
  const read = vi.fn<() => Promise<Result<DirectoryPage>>>()
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(ok(fresh, null));
  const d = new ConversationDirectory('c', 15, new AbortController().signal, read);
  d.start();
  d.observeSnapshot(view(fresh, 1, { previousMessageId: 'user1', nextMessageId: 'user7', predecessorId: null }));
  finish(ok([item(1), item(2)], null));
  await settle(d);
  expect(ids(d)).toEqual(fresh.map(x => x.messageId));
  expect(d.messagesWith([item(1), item(2)])).toEqual(d.items);
});

it('keeps unknown pages of a new branch out of the visible directory until its cursor verifies a live descendant', async () => {
  const read = vi.fn<() => Promise<Result<DirectoryPage>>>()
    .mockResolvedValueOnce(ok([item(1), item(2)], null, 'old'))
    .mockResolvedValueOnce(ok([item(9), item(10)], 'c9', 'new'))
    .mockResolvedValueOnce(ok([item(7), item(8), item(9)], 'c7', 'new'))
    .mockResolvedValueOnce(ok([item(5), item(6), item(7)], 'c5', 'new'))
    .mockResolvedValueOnce(ok([item(0), item(5)], null, 'new'));
  const d = new ConversationDirectory('c', 2, new AbortController().signal, read);
  d.start(); await settle(d);
  d.observeSnapshot(view([item(5), item(6)], 1, { previousMessageId: 'user1', nextMessageId: 'user5' }));
  await settle(d);
  expect(ids(d)).toEqual(['user5', 'user6']); expect(d.has('user10')).toBe(false);
  d.loadMore(); await settle(d);
  expect(ids(d)).toEqual(['user5', 'user6']);
  d.loadMore(); await settle(d);
  expect(d.error).toBeNull();
  expect(ids(d)).toContain('user10');
  d.loadMore(); await settle(d);
  expect(ids(d)).toEqual(['user7','user8','user9','user10']);
  d.loadMore(); await settle(d);
  expect(ids(d)).toContain('user5');
  d.loadMore(); await settle(d);
  expect(ids(d)).toEqual(['user0','user5','user6','user7','user8','user9','user10']);
  expect(read.mock.calls.map(call => (call as unknown[])[1])).toEqual([null, null, 'c9', 'c7', 'c5']);
});

it.each([true, false])('automatically restores the recent turns of a selected old branch (earlier fork previously loaded: %s)', async hadFork => {
  const old = Array.from({ length: 10 }, (_, i) => item(i + 1));
  let path = old, reads = 0;
  const read = vi.fn(async (_id: string, before: string | null, size: number) => {
    const end = before === null ? path.length : Number(before);
    const first = reads++ === 0;
    const start = hadFork && first ? 0 : Math.max(0, end - size);
    return ok(path.slice(start, end), start ? String(start) : null, path.at(-1)!.messageId);
  });
  const d = new ConversationDirectory('c', 2, new AbortController().signal, read);
  d.start(); await settle(d);
  expect(ids(d)).toEqual(['user9','user10']);
  path = [item(50)];
  d.observeSnapshot(view(path, 1, { previousMessageId: 'user1', nextMessageId: 'user50' }));
  await settle(d);
  expect(ids(d)).toEqual(['user50']);
  const beforeReturn = read.mock.calls.length;
  path = old;
  d.observeSnapshot(view([old[0]!], 2, { previousMessageId: 'user50', nextMessageId: 'user1' }));
  await settle(d);
  expect(d.error).toBeNull();
  expect(ids(d)).toEqual(['user9','user10']);
  expect(read.mock.calls.length - beforeReturn).toBe(hadFork ? 1 : 5);
});

it('quietly rechecks a lagging head after a completed stream, independently of how many tokens were observed', async () => {
  vi.useFakeTimers();
  const life = new AbortController(), old = [item(1), item(2)], fresh = [item(1), item(3), item(3, 'assistant')];
  let server = old;
  const read = vi.fn(async () => ok(server, null));
  const d = new ConversationDirectory('c', 5, life.signal, read);
  try {
    d.start(); await Promise.resolve();
    const fork = view(fresh, 1, { previousMessageId: 'user2', nextMessageId: 'user3', predecessorId: 'user1' });
    const frame = (stamp: number, state: 'streaming' | 'final'): ConversationSnapshot => ({ ...view(fresh, stamp),
      messages: fork.messages.map(row => row.role === 'assistant' ? { ...row, state, text: '输出' + stamp } : row) });
    d.observeSnapshot({ ...frame(1, 'streaming'), branchSwitch: fork.branchSwitch! });
    await Promise.resolve();
    for (let i = 2; i < 30; i++) d.observeSnapshot(frame(i, 'streaming'));
    expect(read).toHaveBeenCalledTimes(2);
    expect(d.error).toBeNull(); expect(d.has('user3')).toBe(true);
    server = fresh;
    d.observeSnapshot(frame(30, 'final'));
    await vi.runAllTimersAsync();
    expect(read).toHaveBeenCalledTimes(3);
    expect(d.error).toBeNull(); expect(d.hasMore).toBe(false);
  } finally { life.abort(); vi.useRealTimers(); }
});

it('bounds delayed rechecks and cancels the previous selection timers when the route ends', async () => {
  vi.useFakeTimers();
  const life = new AbortController(), old = [item(1)], fresh = [item(2)];
  const read = vi.fn(async () => ok(old, null));
  const d = new ConversationDirectory('c', 2, life.signal, read);
  try {
    d.start(); await Promise.resolve();
    d.observeSnapshot(view(fresh, 1, { previousMessageId: 'user1', nextMessageId: 'user2' }));
    await vi.runAllTimersAsync();
    expect(read).toHaveBeenCalledTimes(4); // initial, switch and two bounded delayed reads
    expect(d.has('user2')).toBe(true); expect(d.error).toBeNull();
    d.observeSnapshot(view([item(3)], 2, { previousMessageId: 'user2', nextMessageId: 'user3' }));
    await Promise.resolve(); life.abort(); const reads = read.mock.calls.length;
    await vi.runAllTimersAsync();
    expect(read).toHaveBeenCalledTimes(reads);
  } finally { life.abort(); vi.useRealTimers(); }
});

it('checks recent turns on a visible page, stops when disabled and ignores a sibling tail or a late response', async () => {
  vi.useFakeTimers();
  const life = new AbortController();
  let server = [item(1), item(2)];
  const read = vi.fn(async () => ok(server, null));
  const d = new ConversationDirectory('c', 5, life.signal, read);
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  try {
    d.setSilentRefresh(document, true);
    d.start(); await vi.advanceTimersByTimeAsync(1);
    server = [item(1), item(2), item(3)];
    await vi.advanceTimersByTimeAsync(62_000);
    expect(ids(d)).toEqual(['user1', 'user2', 'user3']);
    expect(d.hasMore).toBe(false);
    const notify = vi.fn();
    d.subscribe(notify);
    server = [item(1), item(2), item(33)];
    await vi.advanceTimersByTimeAsync(62_000);
    expect(ids(d)).toEqual(['user1', 'user2', 'user3']);
    expect(notify).not.toHaveBeenCalled();
    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
    read.mockClear();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(read).not.toHaveBeenCalled();
    let finish!: (page: Result<DirectoryPage>) => void;
    read.mockImplementationOnce(() => new Promise(r => { finish = r; }));
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(3000);
    expect(read).toHaveBeenCalledOnce();
    expect(d.loading).toBe(false);
    d.setSilentRefresh(document, false);
    finish(ok([item(3), item(4)], null));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(read).toHaveBeenCalledOnce();
    expect(ids(d)).toEqual(['user1', 'user2', 'user3']);
    d.observeSnapshot(view([item(3), item(5)], 1));
    expect(d.has('user5')).toBe(true);
  } finally { life.abort(); hidden.mockRestore(); vi.useRealTimers(); }
});

it('rearms an overdue silent check on focus after a suspended tab wakes', async () => {
  vi.useFakeTimers();
  const life = new AbortController();
  const read = vi.fn(async () => ok([item(1)], null));
  const d = new ConversationDirectory('c', 5, life.signal, read);
  try {
    d.setSilentRefresh(document, true);
    d.start(); await vi.advanceTimersByTimeAsync(1);
    expect(read).toHaveBeenCalledOnce();
    vi.setSystemTime(Date.now() + 3_600_000);
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(1250);
    expect(read).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(read).toHaveBeenCalledTimes(2);
  } finally { life.abort(); vi.useRealTimers(); }
});

it('rechecks a missing tail once per burst and never rewinds a newer mounted prompt', async () => {
  vi.useFakeTimers();
  const life = new AbortController();
  let finish!: (page: Result<DirectoryPage>) => void;
  const read = vi.fn<() => Promise<Result<DirectoryPage>>>()
    .mockResolvedValueOnce(ok([item(1), item(2)], null))
    .mockImplementationOnce(() => new Promise(r => { finish = r; }));
  const d = new ConversationDirectory('c', 2, life.signal, read);
  try {
    d.setSilentRefresh(document, true);
    d.start(); await vi.advanceTimersByTimeAsync(1);
    for (let n = 1; n <= 50; n++) d.observeSnapshot(view([item(3), { ...item(3, 'assistant'), preview: String(n) }], n));
    await vi.advanceTimersByTimeAsync(3000);
    expect(read).toHaveBeenCalledTimes(2);
    d.observeSnapshot(view([item(2), item(3), item(4)], 51));
    finish(ok([item(2), item(3)], null));
    await vi.advanceTimersByTimeAsync(1000);
    expect(ids(d)).toEqual(['user1', 'user2', 'user3', 'user4']);
    expect(d.error).toBeNull();
    life.abort();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(read).toHaveBeenCalledTimes(2);
  } finally { life.abort(); vi.useRealTimers(); }
});

it('recovers a failed first read in the background and backs off after rate limiting', async () => {
  vi.useFakeTimers();
  const life = new AbortController();
  const read = vi.fn<() => Promise<Result<DirectoryPage>>>()
    .mockResolvedValueOnce({ ok: false, error: { code: 'UNAVAILABLE', message: 'offline' } })
    .mockResolvedValueOnce(ok([item(1), item(2)], null))
    .mockResolvedValueOnce({ ok: false, error: { code: 'BUSY', message: 'rate limited' } })
    .mockResolvedValueOnce(ok([item(2), item(3)], null));
  const d = new ConversationDirectory('c', 5, life.signal, read);
  try {
    d.setSilentRefresh(document, true);
    d.start(); await vi.advanceTimersByTimeAsync(1);
    expect(d.error).toBe('offline');
    await vi.advanceTimersByTimeAsync(16_000);
    expect(ids(d)).toEqual(['user1', 'user2']);
    expect(d.error).toBeNull();
    await vi.advanceTimersByTimeAsync(62_000);
    expect(read).toHaveBeenCalledTimes(3);
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(170_000);
    expect(read).toHaveBeenCalledTimes(3);
    expect(d.error).toBeNull();
    await vi.advanceTimersByTimeAsync(140_000);
    expect(ids(d)).toEqual(['user1', 'user2', 'user3']);
  } finally { life.abort(); vi.useRealTimers(); }
});

it('does not let a stale first recovery hide the only mounted window when it cannot be joined', async () => {
  vi.useFakeTimers();
  const life = new AbortController();
  const read = vi.fn<() => Promise<Result<DirectoryPage>>>()
    .mockResolvedValueOnce({ ok: false, error: { code: 'UNAVAILABLE', message: 'offline' } })
    .mockResolvedValueOnce(ok([item(1), item(2)], null))
    .mockResolvedValueOnce(ok([item(2), item(3), item(4)], 'older'));
  const d = new ConversationDirectory('c', 3, life.signal, read);
  try {
    d.setSilentRefresh(document, true);
    d.start(); await vi.advanceTimersByTimeAsync(1);
    d.observeSnapshot(view([item(3), item(4)], 1));
    await vi.advanceTimersByTimeAsync(16_000);
    expect(ids(d)).toEqual(['user3', 'user4']);
    await vi.advanceTimersByTimeAsync(61_000);
    expect(ids(d)).toEqual(['user2', 'user3', 'user4']);
    expect(d.hasMore).toBe(true);
  } finally { life.abort(); vi.useRealTimers(); }
});

it('slices oversized pages by questions, keeps their answers and uses spare rounds before another request', async () => {
  const all = Array.from({ length: 9 }, (_, i) => [item(i), item(i, 'assistant')]).flat();
  const read = vi.fn(async () => ok(all, null));
  const d = new ConversationDirectory('c', 4, new AbortController().signal, read);
  d.start(); await settle(d);
  expect(ids(d)).toEqual(all.slice(-8).map(x => x.messageId));
  expect(d.has('user0')).toBe(false);
  d.setBatchSize(3); d.loadMore(); await settle(d);
  expect(ids(d)).toEqual(all.slice(-14).map(x => x.messageId));
  d.loadMore(); await settle(d);
  expect(d.hasMore).toBe(false); expect(read).toHaveBeenCalledTimes(1);
  expect(d.has('user0')).toBe(true);
});

it('retains the committed cursor on failure, de-duplicates page overlap and ignores concurrent clicks', async () => {
  const read = vi.fn<() => Promise<Result<DirectoryPage>>>().mockResolvedValueOnce(ok([item(3), item(4)], 'c3'))
    .mockResolvedValueOnce({ ok: false, error: { code: 'BUSY', message: '稍后再试' } })
    .mockResolvedValueOnce(ok([item(1), item(2), item(3)], null));
  const d = new ConversationDirectory('c', 2, new AbortController().signal, read);
  d.start(); d.loadMore(); await settle(d);
  d.loadMore(); d.loadMore(); await settle(d);
  expect(d.error).toBe('稍后再试'); expect(ids(d)).toEqual(['user3', 'user4']);
  d.loadMore(); await settle(d);
  expect(ids(d)).toEqual(['user1', 'user2', 'user3', 'user4']); expect(d.hasMore).toBe(false);
  expect(read.mock.calls.map(call => (call as unknown[])[1])).toEqual([null, 'c3', 'c3']);
});

it('can fill a custom batch even when the server delivers only one question per page', async () => {
  let n = 20;
  const read = vi.fn(async () => { const row = item(n--); return ok([row], n ? String(n) : null); });
  const d = new ConversationDirectory('c', 15, new AbortController().signal, read);
  d.start(); await settle(d);
  expect(d.items).toHaveLength(15); expect(read).toHaveBeenCalledTimes(15);
  expect(d.error).toBeNull();
});

it('shows a confirmed short page while the next response is still pending', async () => {
  let finish!: (result: Result<DirectoryPage>) => void;
  const read = vi.fn<() => Promise<Result<DirectoryPage>>>()
    .mockResolvedValueOnce(ok([item(3)], 'c3'))
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const d = new ConversationDirectory('c', 3, new AbortController().signal, read);
  const seen: string[][] = [];
  d.subscribe(() => seen.push(ids(d)));
  d.start();
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  try {
    expect(d.loading).toBe(true);
    expect(seen).toContainEqual(['user3']);
    d.loadMore();
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    finish(ok([item(1), item(2)], null));
    await settle(d);
  }
  expect(ids(d)).toEqual(['user1', 'user2', 'user3']);
});

it('starts the replacement branch with one batch after a deep cursor goes stale', async () => {
  const size = 15;
  let tip = 'original';
  const read = vi.fn(async (_id: string, before: string | null, limit: number) => {
    const end = Number(before ?? 1200);
    const start = Math.max(0, end - limit);
    const offset = tip === 'original' ? 0 : 1200;
    return ok(Array.from({ length: end - start }, (_, i) => item(offset + start + i)), String(start), tip);
  });
  const d = new ConversationDirectory('c', size, new AbortController().signal, read);
  for (let i = 0; i < 20; i++) { d.loadMore(); await settle(d); }
  expect(d.items).toHaveLength(300);
  tip = 'new';
  d.loadMore(); await settle(d);
  expect(d.error).toBeTruthy();
  expect(d.items).toHaveLength(300);
  read.mockClear();
  d.loadMore(); await settle(d);
  expect(read.mock.calls).toHaveLength(1);
  expect(ids(d)).toEqual(Array.from({ length: size }, (_, i) => 'user' + (2400 - size + i)));
  expect(d.has('user1199')).toBe(false);
});

it('continues showing new user messages when the last answer has not mounted in the DOM', async () => {
  const d = new ConversationDirectory('c', 3, new AbortController().signal,
    async () => ok([item(2), item(2, 'assistant'), item(3), item(3, 'assistant')], null));
  d.start(); await settle(d);
  expect(d.messagesWith([item(1), item(3), item(4)]).map(x => x.messageId))
    .toEqual(['user2', 'assistant2', 'user3', 'assistant3', 'user4']);
});

it('does not append the cached tail of an alternative answer to the selected branch', async () => {
  const d = new ConversationDirectory('c', 3, new AbortController().signal,
    async () => ok([item(2), item(3), item(33, 'assistant')], null));
  d.start(); await settle(d);
  expect(d.messagesWith([item(2), item(3), item(31, 'assistant'), item(4)]).map(x => x.messageId))
    .toEqual(['user2', 'user3', 'assistant33']);
});

it('publishes a newly rendered question when the account and rendered answer IDs differ', async () => {
  const old = [item(1), item(1, 'assistant'), item(11, 'assistant')];
  const mounted = [item(1), item(111, 'assistant')];
  const d = new ConversationDirectory('c', 3, new AbortController().signal, async () => ok(old, null));
  d.start(); await settle(d);
  d.observeSnapshot(view(mounted, 1));
  d.observeSnapshot(view([...mounted, item(2)], 2));
  const visible = d.messagesWith(old);
  expect(visible.filter(m => m.role === 'user').map(m => m.messageId)).toEqual(['user1','user2']);
  expect(d.has('user2')).toBe(true);
  d.observeSnapshot(view([...mounted, item(2), item(2, 'assistant'), item(3)], 3));
  expect(d.has('user3')).toBe(true);
});

it('shows a live sent question before the first account page and keeps it through a late response', async () => {
  let finish!: (page: Result<DirectoryPage>) => void;
  const d = new ConversationDirectory('c', 3, new AbortController().signal, () => new Promise(r => { finish = r; }));
  d.start();
  const anchor = [item(1), item(1,'assistant')];
  d.observeSnapshot(view(anchor, 1));
  d.observeSnapshot(view([...anchor, item(2)], 2));
  expect(d.messagesWith([]).map(m => m.messageId)).toEqual(['user1','assistant1','user2']);
  expect(d.has('user2')).toBe(true);
  finish(ok(anchor, null)); await settle(d);
  expect(d.messagesWith([]).map(m => m.messageId)).toEqual(['user1','assistant1','user2']);
  expect(d.has('user2')).toBe(true);
});

it('keeps a follow-up already present at cold mount when a lagging account response uses another answer ID', async () => {
  const d = new ConversationDirectory('c', 3, new AbortController().signal,
    async () => ok([item(1), item(10,'assistant')], null));
  const mounted = [item(1), item(1,'assistant'), item(2)];
  const oldIndex = [item(1), item(10,'assistant'), item(20)];
  d.observeSnapshot(view(mounted, 1)); d.start(); await settle(d);
  expect(d.messagesWith(oldIndex).map(m => m.messageId)).toEqual(mounted.map(m => m.messageId));
  expect(d.has('user2')).toBe(true);
  expect(d.has('user20')).toBe(false);
});

it('keeps the leading partial answer with its own earlier question when a page splits a turn', async () => {
  const read = vi.fn<() => Promise<Result<DirectoryPage>>>()
    .mockResolvedValueOnce(ok([item(1, 'assistant'), item(2), item(2, 'assistant')], 'c2'))
    .mockResolvedValueOnce(ok([item(1), item(1, 'assistant')], null));
  const d = new ConversationDirectory('c', 1, new AbortController().signal, read);
  d.start(); await settle(d);
  expect(ids(d)).toEqual(['user2', 'assistant2']);
  d.loadMore(); await settle(d);
  expect(ids(d)).toEqual(['user1', 'assistant1', 'user2', 'assistant2']);
});

it('does not publish a late response after leaving the conversation', async () => {
  const ctrl = new AbortController();
  let finish!: (result: Result<DirectoryPage>) => void;
  const d = new ConversationDirectory('c', 15, ctrl.signal, () => new Promise(resolve => { finish = resolve; }));
  const notified = vi.fn(); d.subscribe(notified); d.start();
  ctrl.abort(); finish(ok([item(7)], null)); await settle(d);
  expect(d.items).toEqual([]); expect(notified).toHaveBeenCalledTimes(1);
});

it('rejects a changed branch or looping cursor and leaves published entries usable', async () => {
  for (const older of [ok([item(1)], 'start'), ok([item(1)], null, 'another branch')]) {
    const read = vi.fn<() => Promise<Result<DirectoryPage>>>().mockResolvedValueOnce(ok([item(2)], 'start'))
      .mockResolvedValueOnce(older).mockResolvedValueOnce(ok([item(8), item(9)], null, 'fresh'));
    const d = new ConversationDirectory('c', 1, new AbortController().signal, read);
    d.start(); await settle(d);
    d.loadMore(); await settle(d);
    expect(d.error).toBeTruthy(); expect(ids(d)).toEqual(['user2']);
    d.loadMore(); await settle(d); expect(ids(d)).toEqual(['user9']);
    d.loadMore(); await settle(d); expect(ids(d)).toEqual(['user8', 'user9']);
  }
});

it('only exposes public previews on the selected legacy branch, even with an unfinished answer', () => {
  const msg = (id: string, role: string, text: string, meta = {}) => ({ id, author: { role }, metadata: meta,
    content: { content_type: 'text', parts: [text] } });
  const raw = { id: 'c', current_node: 'pending', mapping: {
    root: { parent: null, message: null, children: ['picked', 'sibling'] },
    picked: { parent: 'root', message: msg('picked', 'user', '相同'.repeat(100)), children: ['hidden'] },
    hidden: { parent: 'picked', message: msg('hidden', 'user', 'private', { is_user_system_message: true }), children: ['pending'] },
    pending: { parent: 'hidden', message: msg('pending', 'assistant', ''), children: [] },
    sibling: { parent: 'root', message: msg('sibling', 'user', '相同'), children: [] },
  } };
  expect(directoryItems('c', branchRecords(raw, 'c').records)).toEqual([
    { ...item(0), messageId: 'picked', preview: '相同'.repeat(60) },
  ]);
});

it.each([1, 7, 15, 37, 100])('preserves exact round boundaries with irregular overlapping pages, initial batch %i', async firstSize => {
  const total = 251;
  const all = Array.from({ length: total }, (_, i) => [item(i), item(i, 'assistant')]).flat();
  const pageLengths = [5, 12, 2, 31, 7, 19];
  const batchSizes = [firstSize, 1, 37, 100, 15];
  let reads = 0;
  const read = async (_id: string, before: string | null) => {
    const end = Number(before ?? all.length);
    const from = Math.max(0, end - pageLengths[reads % pageLengths.length]!);
    const overlap = reads++ % 4;
    return ok(all.slice(from, end + overlap), from ? String(from) : null);
  };
  const d = new ConversationDirectory('c', firstSize, new AbortController().signal, read);
  let requested = 0;
  for (let click = 0; requested < total; click++) {
    const batch = batchSizes[click % batchSizes.length]!;
    d.setBatchSize(batch);
    d.loadMore(); await settle(d);
    requested = Math.min(total, requested + batch);
    const expected = all.slice(-2 * requested);
    expect(ids(d)).toEqual(expected.map(x => x.messageId));
    expect(d.has(expected[0]!.messageId)).toBe(true);
    expect(d.error).toBeNull();
  }
  expect(d.hasMore).toBe(false);
});

it('serves ten thousand legacy rounds in configured batches from one graph read', async () => {
  const turns = 10_000;
  const records = Array.from({ length: turns }, (_, i) => [item(i), item(i, 'assistant')]).flat();
  const read = vi.fn(async () => ok(records, null));
  const d = new ConversationDirectory('c', 1, new AbortController().signal, read);
  d.start(); await settle(d);
  expect(ids(d)).toEqual(['user9999', 'assistant9999']);
  d.setBatchSize(100);
  for (let i = 0; i < 100; i++) {
    d.loadMore(); await settle(d);
    expect(d.items.length).toBe(2 * Math.min(turns, 1 + (i + 1) * 100));
  }
  expect(d.items).toEqual(records);
  expect(d.hasMore).toBe(false);
  expect(read).toHaveBeenCalledOnce();
});
