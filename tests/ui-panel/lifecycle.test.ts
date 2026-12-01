import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fixture } from './fixture';

let root: ShadowRoot;
let f: ReturnType<typeof fixture>;
const control = (name: string) => {
  const button = Array.from(root.querySelectorAll('button')).find(b => (b.getAttribute('aria-label') ?? b.textContent) === name);
  if (!button) throw new Error('Missing control ' + name);
  return button;
};
beforeEach(() => {
  const host = document.createElement('div');
  document.body.append(host);
  root = host.attachShadow({ mode: 'open' });
  f = fixture(root);
});
afterEach(() => { f.lifetime.abort(); document.body.replaceChildren(); });

it('invalidates an in-flight search on a new index revision and ignores a late reply after remount', async () => {
  control('打开对话导航').click();
  const input = root.querySelector('input')!;
  input.value = '发布';
  input.dispatchEvent(new Event('input'));
  await vi.waitFor(() => expect(f.requests).toHaveLength(1));
  f.publish({});
  await vi.waitFor(() => expect(f.requests).toHaveLength(2));
  f.reply(0, { ok: false, error: { code: 'UNAVAILABLE', message: '旧查询错误' } });
  expect(root.textContent).not.toContain('旧查询错误');
  const old = f;
  f = fixture(root, 'next-conversation');
  old.reply(1, { ok: false, error: { code: 'UNAVAILABLE', message: '旧会话错误' } });
  await vi.waitFor(() => {
    expect(old.indices.readers).toBe(0);
    expect(old.reading.readers).toBe(0);
  });
  control('打开对话导航').click();
  expect(root.querySelectorAll('.tm-panel-layer')).toHaveLength(1);
  expect(root.textContent).not.toContain('旧会话错误');
});

it('keeps index stream errors visible when the drawer first opens', async () => {
  f.indices.publish({ ok: false, error: { code: 'UNAVAILABLE', message: '索引连接中断' } });
  await vi.waitFor(() => expect(f.indices.readers).toBe(0));
  control('打开对话导航').click();
  control('目录').click();
  expect(root.querySelector('[role=tabpanel]')?.textContent).toContain('索引连接中断');
});

it('reads v1 bookmarks from indexed items and saves a note through the original repository port', async () => {
  f = fixture(root, 'old', 0, true);
  const { bookmarks: _bookmarks, topics: _topics, ...legacy } = f.index;
  const [first, ...rest] = legacy.items;
  const ref = { conversationId: 'old', messageId: 'q1' };
  f.indices.publish({ ok: true, value: { ...legacy, revision: 8, items: [{ ...first!,
    bookmark: { ...ref, note: '<b>备忘</b>', createdAt: 1, updatedAt: 2 } }, ...rest] } });
  control('打开对话导航').click();
  control('收藏').click();
  await vi.waitFor(() => expect(root.textContent).toContain('<b>备忘</b>'));
  expect(root.querySelector('.tm-note b')).toBeNull();
  control('编辑收藏 如何安排发布？').click();
  const note = root.querySelector('textarea')!;
  note.value = '已审核'; note.dispatchEvent(new Event('input'));
  expect(root.querySelector('[data-focus=bookmark-tags]')).toBeNull();
  root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  expect(f.puts).toEqual([{ target: ref, update: { note: '已审核' } }]);
  f.writes[0]!(true);
});

it('reports genuine backfill progress and cancels only the active backfill', async () => {
  let supplied: AbortSignal | undefined;
  vi.spyOn(f.services.navigation, 'backfill').mockImplementation(async function* (request, signal) {
    supplied = signal;
    yield { conversationId: request.conversationId, steps: 2, phase: 'running', index: f.index };
    if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
    yield { conversationId: request.conversationId, steps: 2, phase: 'cancelled', index: f.index };
  });
  control('打开对话导航').click();
  await vi.waitFor(() => expect(control('补全历史')).toBeDefined());
  control('补全历史').click();
  await vi.waitFor(() => expect(root.textContent).toContain('已尝试 2 步'));
  control('取消历史补全').click();
  await vi.waitFor(() => expect(root.textContent).toContain('已取消历史补全'));
  expect(supplied?.aborted).toBe(true);
  expect(f.indices.readers).toBe(1);
});

it('bookmarks the observed reading node directly from the bookmarks view', async () => {
  control('打开对话导航').click();
  control('收藏').click();
  const target = { conversationId: 'panel-fixture', messageId: 'a1', headingId: 'plan' };
  f.reading.publish({ ok: true, value: target });
  await vi.waitFor(() => expect(control('收藏当前节点 实施步骤')).toBeDefined());
  control('收藏当前节点 实施步骤').click();
  expect(f.puts[0]?.target).toEqual(target);
  f.writes[0]!(true);
});
