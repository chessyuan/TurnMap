// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ConversationHistorySource, ConversationMetadata, Result } from '../../../src/shared';
import { mountExport } from '../../../src/content/ui/export';
import { buildHistoryZip, type BatchOutcome, type BatchProgress } from '../../../src/content/ui/export/batch';
import { setup } from '../../data/helpers';

vi.mock('../../../src/content/ui/export/batch', () => ({ buildHistoryZip: vi.fn() }));
const build = vi.mocked(buildHistoryZip);
const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const chat = (id: string, title = id): ConversationMetadata => ({ conversationId: id, title, url: 'https://chatgpt.com/c/' + id });
const finished = (succeeded: number): Result<BatchOutcome> => ok({ blob: new Blob(['zip']), failures: [], succeeded });
const button = (name: string) => [...document.querySelectorAll('button')].find(b => b.textContent === name)!;
const checkbox = (id: string) => [...document.querySelectorAll<HTMLInputElement>('.batch-choice input')].find(row => row.value === id)!;
function select(name: string, value: string) {
  const control = document.querySelector<HTMLSelectElement>('[aria-label="' + name + '"]')!;
  control.value = value; control.dispatchEvent(new Event('change'));
}
function search(text: string) {
  const control = document.querySelector<HTMLInputElement>('[aria-label="搜索对话"]')!;
  control.value = text; control.dispatchEvent(new Event('input'));
}
async function mount(list: ConversationHistorySource['list'], local: ConversationMetadata[] = [], archive: ConversationMetadata[] = []) {
  const { service } = await setup();
  const ctrl = new AbortController();
  const history: ConversationHistorySource = { list, listFiles: () => archive, read: vi.fn() };
  mountExport(document.body, { ...service, listConversations: async () => ok(local), history }, {}, ctrl.signal);
  select('导出方式', 'batch');
  return ctrl;
}
const names: string[] = [];
beforeEach(() => {
  names.length = 0;
  build.mockReset();
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:turnmap-test');
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download); });
});
afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren(); });

it('enables individual selection during pagination, then selects every loaded ID including filtered or undisplayed rows', async () => {
  let listed!: (result: Result<readonly ConversationMetadata[]>) => void;
  const ctrl = await mount(() => new Promise(resolve => { listed = resolve; }), [chat('local')], [chat('both'), chat('file-only')]);
  await vi.waitFor(() => expect(checkbox('local')).toBeTruthy());
  expect(button('全选全部对话').disabled).toBe(true);
  checkbox('local').click();
  search('file-only');
  expect(document.body.textContent).toContain('已选 1 个对话');
  listed(ok([chat('both'), ...Array.from({ length: 67 }, (_, n) => chat('account-' + n, '同名'))]));
  await vi.waitFor(() => expect(button('全选全部对话').disabled).toBe(false));
  expect(document.querySelectorAll('.batch-choice')).toHaveLength(1);
  button('全选全部对话').click();
  expect(document.body.textContent).toContain('已选 70 个对话');
  search('');
  expect(checkbox('local').checked).toBe(true);
  expect(checkbox('both').checked).toBe(true);
  expect(document.querySelectorAll('.batch-choice')).toHaveLength(30);
  expect(document.querySelector<HTMLSelectElement>('[aria-label="导出会话"]')!.options).toHaveLength(0);
  button('显示更多对话').click();
  expect(document.querySelectorAll('.batch-choice')).toHaveLength(60);
  checkbox('account-0').click();
  search('account-66');
  expect(checkbox('account-66').checked).toBe(true);
  select('文件格式', 'json');
  build.mockResolvedValue(finished(69));
  button('下载 ZIP').click();
  await vi.waitFor(() => expect(names).toHaveLength(1));
  expect(names[0]).toMatch(/^TurnMap-conversations-\d{4}-\d{2}-\d{2}\.zip$/);
  const [, targets, format] = build.mock.calls[0]!;
  expect(format).toBe('json');
  expect(new Set(targets.map(t => t.conversationId)).size).toBe(69);
  expect(targets).toEqual(expect.arrayContaining([{ conversationId: 'file-only', title: 'file-only', source: 'archive' },
    { conversationId: 'both', title: 'both', source: 'archive' }, { conversationId: 'account-66', title: '同名', source: 'account' }]));
  expect(targets.some(t => t.conversationId === 'account-0')).toBe(false);
  select('批量优先来源', 'account');
  button('下载 ZIP').click();
  await vi.waitFor(() => expect(names).toHaveLength(2));
  expect(build.mock.calls[1]![1].find(t => t.conversationId === 'both')?.source).toBe('account');
  expect(build.mock.calls[1]![1].find(t => t.conversationId === 'file-only')?.source).toBe('archive');
  button('取消全选').click();
  expect(button('下载 ZIP').disabled).toBe(true);
  expect(checkbox('account-66').checked).toBe(false);
  ctrl.abort();
});

it('uses only listed choices after a catalog error and explains each failed conversation without downloading an empty ZIP', async () => {
  const ctrl = await mount(async () => ({ ok: false, error: { code: 'UNAVAILABLE', message: '未登录' } }),
    [chat('one', '同名')], [chat('two', '同名')]);
  await vi.waitFor(() => expect(button('全选全部对话').disabled).toBe(false));
  expect(document.body.textContent).toContain('部分目录读取失败');
  button('全选全部对话').click();
  const failure = { conversationId: 'one', title: '同名', reason: '<b>账号不可用</b>' };
  build.mockResolvedValueOnce(ok({ blob: new Blob(['zip']), succeeded: 1, failures: [failure] }));
  button('下载 ZIP').click();
  await vi.waitFor(() => expect(document.body.textContent).toContain('成功 1 个，失败 1 个'));
  expect(names).toHaveLength(1);
  const details = document.querySelector<HTMLDetailsElement>('.batch-failures')!;
  expect(details.hidden).toBe(false);
  details.open = true; details.dispatchEvent(new Event('toggle'));
  expect(details.textContent).toContain('同名 · one');
  expect(details.textContent).toContain(failure.reason);
  expect(details.querySelector('b')).toBe(null);
  build.mockResolvedValueOnce(ok({ blob: null, succeeded: 0, failures: [failure, { ...failure, conversationId: 'two' }] }));
  button('下载 ZIP').click();
  await vi.waitFor(() => expect(document.body.textContent).toContain('未生成 ZIP。成功 0 个，失败 2 个'));
  expect(names).toHaveLength(1);
  ctrl.abort();
});

it('includes partial catalog rows in select-all and reuses verified links for batch export', async () => {
  const { service } = await setup();
  const ctrl = new AbortController();
  const read = vi.fn<ConversationHistorySource['read']>(async id => ok({
    metadata: chat(id), source: 'account', omittedParts: 0, messages: [],
  }));
  const history: ConversationHistorySource = { list: vi.fn(), read,
    listCatalog: async () => ok({ conversations: [chat('found')], warnings: ['项目分页中断'] }) };
  mountExport(document.body, { ...service, history }, {}, ctrl.signal);
  select('导出方式', 'batch');
  await vi.waitFor(() => expect(document.body.textContent).toContain('全选仅涵盖本次找到的 1 个对话'));
  const input = document.querySelector<HTMLInputElement>('[aria-label="ChatGPT 对话链接"]')!;
  input.value = '/c/by-link'; input.dispatchEvent(new Event('input')); button('验证并选择对话').click();
  await vi.waitFor(() => expect(checkbox('by-link').checked).toBe(true));
  button('全选全部对话').click();
  expect(document.body.textContent).toContain('已选 2 个对话');
  build.mockImplementation(async (data, targets, _format, signal) => {
    for (const target of targets) expect((await data.history!.read(target.conversationId, signal, target.source)).ok).toBe(true);
    return finished(targets.length);
  });
  button('下载 ZIP').click();
  await vi.waitFor(() => expect(names).toHaveLength(1));
  expect(read.mock.calls.map(([id]) => id)).toEqual(['by-link', 'found']);
  ctrl.abort();
});

it('waits for every chosen archive file before enabling select-all, while leaving the existing choices available', async () => {
  const { service } = await setup();
  const ctrl = new AbortController();
  const archive: ConversationMetadata[] = [];
  let finish!: () => void;
  const history: ConversationHistorySource = { list: async () => ok([chat('online')]), read: vi.fn(), listFiles: () => archive,
    loadFiles: () => new Promise(resolve => { finish = () => {
      archive.push(chat('file-one'), chat('file-two')); resolve(ok(2));
    }; }) };
  mountExport(document.body, { ...service, history }, {}, ctrl.signal);
  select('导出方式', 'batch');
  await vi.waitFor(() => expect(button('全选全部对话').disabled).toBe(false));
  const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
  Object.defineProperty(input, 'files', { value: [new File(['[]'], 'conversations-1.json'), new File(['[]'], 'conversations-2.json')] });
  input.dispatchEvent(new Event('change'));
  expect(button('全选全部对话').disabled).toBe(true);
  expect(checkbox('online').disabled).toBe(false);
  checkbox('online').click();
  finish();
  await vi.waitFor(() => expect(button('全选全部对话').disabled).toBe(false));
  button('全选全部对话').click();
  expect(document.body.textContent).toContain('已选 3 个对话');
  expect(checkbox('file-two').checked).toBe(true);
  ctrl.abort();
});

it('shows real progress, cancels without downloading and ignores late results from a canceled run', async () => {
  const ctrl = await mount(async () => ok([chat('first'), chat('second')]));
  await vi.waitFor(() => expect(button('全选全部对话').disabled).toBe(false));
  button('全选全部对话').click();
  let done!: (result: Result<BatchOutcome>) => void;
  let update!: (p: BatchProgress) => void;
  build.mockImplementationOnce((_data, _targets, _format, _signal, notify) => {
    update = notify!; return new Promise(resolve => { done = resolve; });
  });
  button('下载 ZIP').click();
  update({ total: 2, completed: 1, succeeded: 1, failed: 0, currentTitle: 'second' });
  expect(document.querySelector('progress')!.value).toBe(1);
  expect(document.body.textContent).toContain('已完成 1 / 2，成功 1，失败 0。second');
  expect(button('取消全选').disabled).toBe(true);
  button('取消打包').click();
  expect(build.mock.calls[0]![3].aborted).toBe(true);
  expect(button('下载 ZIP').disabled).toBe(false);
  expect(document.body.textContent).toContain('已取消打包');
  update({ total: 2, completed: 2, succeeded: 2, failed: 0, currentTitle: '' });
  done(finished(2));
  await Promise.resolve(); await Promise.resolve();
  expect(names).toEqual([]);
  expect(document.querySelector('progress')!.value).toBe(1);
  select('导出方式', 'single');
  expect(document.querySelector<HTMLSelectElement>('[aria-label="导出范围"]')!.closest('label')!.hidden).toBe(false);
  ctrl.abort();
});
