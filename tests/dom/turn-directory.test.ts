import { expect, it, vi } from 'vitest';
import { ConversationDirectory, type DirectoryPage } from '../../src/content/adapters/chatgpt/turn-directory';
import { branchRecords, directoryItems } from '../../src/content/adapters/chatgpt/transcript';
import type { NavigationItem, Result } from '../../src/shared';

const item = (n: number, role: 'user' | 'assistant' = 'user'): NavigationItem =>
  ({ conversationId: 'c', messageId: role + n, role, preview: '同名', bookmark: null });
const ok = (items: NavigationItem[], before: string | null, tip = 'tip'): Result<DirectoryPage> =>
  ({ ok: true, value: { items, before, tip, owner: null } });
const ids = (directory: ConversationDirectory) => directory.items.map(row => row.messageId);
async function settle(directory: ConversationDirectory) {
  await vi.waitFor(() => { expect(directory.loading).toBe(false); }, { timeout: 1000, interval: 5 });
}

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

it('continues showing new user messages when the last answer has not mounted in the DOM', async () => {
  const d = new ConversationDirectory('c', 3, new AbortController().signal,
    async () => ok([item(2), item(2, 'assistant'), item(3), item(3, 'assistant')], null));
  d.start(); await settle(d);
  expect(d.messagesWith([item(1), item(3), item(4)]).map(x => x.messageId))
    .toEqual(['user2', 'assistant2', 'user3', 'assistant3', 'user4']);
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
