// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import type { ConversationHistorySource, ConversationMetadata, FeatureDataService, Result } from '../../../src/shared';
import { createConversationPicker } from '../../../src/content/ui/settings/conversation-picker';

const chat = (id: string, title: string): ConversationMetadata => ({ conversationId: id, title, url: 'https://chatgpt.com/c/' + id });
const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const offline: Result<never> = { ok: false, error: { code: 'UNAVAILABLE', message: '请在 ChatGPT 登录。' } };
type Catalog = Result<readonly ConversationMetadata[]>;
type Tools = Pick<FeatureDataService, 'listConversations' | 'history'>;
function mount(data: Tools, selected?: string) {
  const ctrl = new AbortController();
  const picker = createConversationPicker(document, data, '目标对话', selected, ctrl.signal, () => {});
  document.body.append(picker.root); picker.start();
  return { ...picker, ctrl };
}
function input(control: HTMLInputElement, value: string) {
  control.value = value; control.dispatchEvent(new Event('input'));
}
afterEach(() => document.body.replaceChildren());

it('keeps conversations from completed pages selectable when another source failed in this catalog run', async () => {
  const history = { list: vi.fn(async () => offline), read: vi.fn(),
    listCatalog: vi.fn(async () => ok({ conversations: [chat('from-page-one', '普通目录第一页')],
      warnings: ['归档列表暂时不可用。'] })) };
  const { root, select, ctrl } = mount({ history, listConversations: async () => ok([]) }, 'from-page-one');
  await vi.waitFor(() => expect(select.value).toBe('from-page-one'));
  expect(root.textContent).toContain('归档列表暂时不可用。');
  expect(root.textContent).toContain('账号已找到 1 个对话');
  expect(history.list).not.toHaveBeenCalled();
  ctrl.abort();
});

it('drops prior account rows at the start of a refresh and only displays warnings from the new workspace', async () => {
  let finish!: (rows: { ok: true; value: { conversations: ConversationMetadata[]; warnings: string[] } }) => void;
  const history: ConversationHistorySource = {
    list: vi.fn(), read: vi.fn(), listFiles: () => [chat('file', '文件对话')],
    listCatalog: vi.fn<NonNullable<ConversationHistorySource['listCatalog']>>()
      .mockResolvedValueOnce(ok({ conversations: [chat('old', '甲工作区')], warnings: ['甲归档暂缺'] }))
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })),
  };
  const { root, select, ctrl } = mount({ history, listConversations: async () => ok([chat('local', '已收录')]) });
  await vi.waitFor(() => expect(root.textContent).toContain('甲归档暂缺'));
  select.value = 'old'; select.dispatchEvent(new Event('change'));
  root.querySelector('button')!.click();
  expect([...select.options].map(o => o.value)).toEqual(['', 'local', 'file']);
  expect(root.textContent).not.toContain('甲归档暂缺');
  finish({ ok: true, value: { conversations: [chat('new', '乙工作区')], warnings: ['乙的项目尚未读完'] } });
  await vi.waitFor(() => expect(root.textContent).toContain('乙的项目尚未读完'));
  expect(select.value).toBe('');
  expect([...select.options].map(o => o.value)).toEqual(['', 'local', 'new', 'file']);
  ctrl.abort();
});

it('offers local choices while account pagination is pending, merges by ID and finds titles and IDs', async () => {
  let complete!: (result: Catalog) => void;
  const history = { list: vi.fn<ConversationHistorySource['list']>(() => new Promise(resolve => { complete = resolve; })),
    read: vi.fn<ConversationHistorySource['read']>() };
  const { root, select, ctrl } = mount({ history, listConversations: async () => ok([chat('one', '旧标题'), chat('two', '同名')]) });
  await vi.waitFor(() => expect(select.options.length).toBe(3));
  expect(select.value).toBe('');
  expect(root.textContent).toContain('账号 读取中');
  select.value = 'two'; select.dispatchEvent(new Event('change'));
  complete(ok([chat('one', '同名'), chat('remote-three', '同名')]));
  await vi.waitFor(() => expect(select.options.length).toBe(4));
  expect(select.value).toBe('two');
  expect(root.textContent).toContain('本地 2 · 账号 2 · 文件 0');
  expect(select.options[1]!.textContent).toBe('同名 · one（本地、账号）');
  expect(select.options[3]!.textContent).toBe('同名 · remote-three（账号）');
  const search = root.querySelector<HTMLInputElement>('input[type=search]')!;
  input(search, 'REMOTE-Th');
  expect([...select.options].map(o => o.value)).toEqual(['', 'remote-three']);
  expect(select.value).toBe('');
  input(search, '旧标题');
  expect([...select.options].map(o => o.value)).toEqual(['', 'one']);
  input(search, '');
  expect(select.value).toBe('');
  ctrl.abort();
});

it('cancels stale account reads on refresh and on unmount while keeping the local catalog usable', async () => {
  const resolves: ((result: Catalog) => void)[] = [];
  const list = vi.fn<ConversationHistorySource['list']>(() => new Promise(resolve => { resolves.push(resolve); }));
  const { root, select, ctrl } = mount({ history: { list, read: vi.fn() }, listConversations: async () => ok([chat('local', '电脑')]) }, 'local');
  await vi.waitFor(() => expect(select.value).toBe('local'));
  const refresh = root.querySelector('button')!;
  refresh.click();
  expect(list.mock.calls[0]![0].aborted).toBe(true);
  resolves[1]!(offline);
  resolves[0]!(ok([chat('stale', '旧目录')]));
  await vi.waitFor(() => expect(root.textContent).toContain('账号目录读取失败。请在 ChatGPT 登录。'));
  expect([...select.options].map(o => o.value)).toEqual(['', 'local']);
  refresh.click();
  resolves[2]!(ok([chat('later-page', '归档对话')]));
  await vi.waitFor(() => expect(select.options.length).toBe(3));
  expect(root.textContent).not.toContain('账号目录读取失败');
  refresh.click();
  ctrl.abort();
  expect(list.mock.lastCall![0].aborted).toBe(true);
  resolves[3]!(ok([]));
});

it('accepts multiple official files and keeps them available across views even when the account is offline', async () => {
  const archive: ConversationMetadata[] = [];
  const history: ConversationHistorySource = {
    list: async () => offline, read: vi.fn(), listFiles: () => archive,
    loadFiles: vi.fn<NonNullable<ConversationHistorySource['loadFiles']>>(async files => {
      archive.push(...files.map((_, n) => chat('file-' + n, '同名文件')));
      return ok(archive.length);
    }),
  };
  const data = { history, listConversations: async () => ok([chat('file-0', '本地名称')]) };
  const first = mount(data);
  const files = [new File(['[]'], 'conversations-000.json'), new File(['[]'], 'conversations-001.json')];
  const control = first.root.querySelector<HTMLInputElement>('input[type=file]')!;
  expect(control.multiple).toBe(true);
  Object.defineProperty(control, 'files', { value: files });
  control.dispatchEvent(new Event('change'));
  await vi.waitFor(() => expect(first.root.textContent).toContain('已读取 2 个对话'));
  expect(history.loadFiles).toHaveBeenCalledWith(files, first.ctrl.signal);
  expect(first.select.options[1]!.textContent).toBe('本地名称 · file-0（本地、文件）');
  first.ctrl.abort();
  first.root.remove();
  const second = mount(data, 'file-1');
  await vi.waitFor(() => expect(second.root.textContent).toContain('账号目录读取失败'));
  expect(second.select.value).toBe('file-1');
  expect(second.select.selectedOptions[0]!.textContent).toContain('file-1（文件）');
  second.ctrl.abort();
});
