// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type FeatureDataService } from '../../../src/shared';
import { mountData } from '../../../src/options/data';

const ok = <T>(value: T) => ({ ok: true as const, value });
const chats = ['first', 'second'].map(id => ({ conversationId: id, title: '同名对话', url: 'https://chatgpt.com/c/' + id }));
const fixture = () => ({
  getDataUsage: vi.fn<FeatureDataService['getDataUsage']>().mockResolvedValue(ok({
    conversationCount: 2, messageCount: 5, bookmarkCount: 3, promptCount: 4, usageBytes: 1536, quotaBytes: null,
  })),
  listConversations: vi.fn<FeatureDataService['listConversations']>().mockResolvedValue(ok(chats)),
  getCoverage: vi.fn<FeatureDataService['getCoverage']>(async id => ok({ conversationId: id, revision: 1, generation: 'g',
    messageCount: 5, loadedCount: 5, indexedCount: 5, pendingCount: 0, failedCount: 0, historyStartReached: true })),
  clearIndexes: vi.fn<FeatureDataService['clearIndexes']>().mockResolvedValue(ok(undefined)),
  clearBookmarks: vi.fn<FeatureDataService['clearBookmarks']>().mockResolvedValue(ok(undefined)),
  resetSettings: vi.fn<FeatureDataService['resetSettings']>().mockResolvedValue(ok(DEFAULT_SETTINGS)),
});
function button(name: string) {
  const buttons = [...document.querySelectorAll('button')];
  return buttons.find(button => (button.getAttribute('aria-label') ?? button.textContent) === name)!;
}
afterEach(() => document.body.replaceChildren());

it('requires an explicit conversation and confirmation, shows available storage measurements', async () => {
  const data = fixture();
  const ctrl = new AbortController();
  mountData(document.body, data, undefined, ctrl.signal);
  await vi.waitFor(() => expect(document.body.textContent).toContain('1.5 KiB'));
  expect(document.body.textContent).toContain('暂不可用');
  expect(button('清理当前对话索引').disabled).toBe(true);
  const select = document.querySelector('select')!;
  expect(select.value).toBe('');
  select.value = 'second';
  select.dispatchEvent(new Event('change'));
  await vi.waitFor(() => expect(button('清理当前对话索引').disabled).toBe(false));
  button('清理当前对话索引').click();
  expect(document.querySelector('.confirm')!.textContent).toContain('同名对话 · second');
  button('取消').click();
  expect(data.clearIndexes).not.toHaveBeenCalled();
  button('清理当前对话索引').click();
  button('确认清理当前对话索引').click();
  await vi.waitFor(() => expect(button('清理当前对话索引').disabled).toBe(false));
  expect(data.clearIndexes).toHaveBeenCalledWith('second', ctrl.signal);
  expect(document.body.textContent).toContain('已完成清理当前对话索引');
  ctrl.abort();
});

it('keeps the global operations separate and never reports a failed reset as successful', async () => {
  const data = fixture();
  data.resetSettings.mockResolvedValue({ ok: false, error: { code: 'STORAGE_FAILED', message: 'test write failed' } });
  const ctrl = new AbortController();
  mountData(document.body, data, 'first', ctrl.signal);
  await vi.waitFor(() => expect(document.querySelector('select')!.value).toBe('first'));
  button('清理全部索引').click();
  button('确认清理全部索引').click();
  await vi.waitFor(() => expect(button('清理全部索引').disabled).toBe(false));
  expect(data.clearIndexes).toHaveBeenCalledWith(null, ctrl.signal);
  expect(data.clearBookmarks).not.toHaveBeenCalled();
  button('清理全部收藏').click();
  button('确认清理全部收藏').click();
  await vi.waitFor(() => expect(button('清理全部收藏').disabled).toBe(false));
  expect(data.clearBookmarks).toHaveBeenCalledWith(ctrl.signal);
  button('重置设置').click();
  button('确认重置设置').click();
  await vi.waitFor(() => expect(document.body.textContent).toContain('无法读写本地数据'));
  expect(document.body.textContent).not.toContain('已完成重置设置');
  ctrl.abort();
});

it('selects an account-only conversation without offering a local deletion and checks retained metadata after clearing', async () => {
  const local = fixture();
  const data = { ...local, history: {
    list: async () => ok([{ conversationId: 'offline-index', title: '从未在此电脑打开', url: 'https://chatgpt.com/c/offline-index' }]),
    read: vi.fn(),
  } };
  const ctrl = new AbortController();
  mountData(document.body, data, 'offline-index', ctrl.signal);
  const select = document.querySelector('select')!;
  await vi.waitFor(() => expect(select.value).toBe('offline-index'));
  expect(document.body.textContent).toContain('尚无本地索引可清理');
  expect(button('清理当前对话索引').disabled).toBe(true);
  expect(data.getCoverage).not.toHaveBeenCalled();
  expect(data.clearIndexes).not.toHaveBeenCalled();
  select.value = 'first';
  select.dispatchEvent(new Event('change'));
  await vi.waitFor(() => expect(button('清理当前对话索引').disabled).toBe(false));
  button('清理当前对话索引').click();
  data.getCoverage.mockImplementation(async id => ok({ conversationId: id, revision: 2, generation: 'cleared',
    messageCount: 0, loadedCount: 0, indexedCount: 0, pendingCount: 0, failedCount: 0, historyStartReached: false }));
  button('确认清理当前对话索引').click();
  await vi.waitFor(() => expect(document.body.textContent).toContain('尚无本地索引可清理'));
  expect(select.value).toBe('first');
  expect(button('清理当前对话索引').disabled).toBe(true);
  expect(data.clearIndexes).toHaveBeenCalledExactlyOnceWith('first', ctrl.signal);
  expect(data.history.read).not.toHaveBeenCalled();
  ctrl.abort();
});
