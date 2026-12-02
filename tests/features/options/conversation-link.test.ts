// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { createConversationPicker } from '../../../src/content/ui/settings/conversation-picker';
import { mountExport } from '../../../src/content/ui/export';
import type { ConversationHistorySource, HistoryTranscript, Result } from '../../../src/shared';
import { message, setup, value } from '../../data/helpers';

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const offline: Result<never> = { ok: false, error: { code: 'UNAVAILABLE', message: '账号目录不可用。' } };
const metadata = (id: string) => ({ conversationId: id, title: '标题 ' + id, url: 'https://chatgpt.com/c/' + id });
const transcript = (id: string): HistoryTranscript => ({ metadata: metadata(id), source: 'account', omittedParts: 0,
  messages: [message(id, 'q', '真实夹具问题'), message(id, 'a', '已核对的回答', 'assistant')] });
const button = (name: string) => [...document.querySelectorAll('button')].find(b => b.textContent === name)!;
const linkInput = () => document.querySelector<HTMLInputElement>('[aria-label="ChatGPT 对话链接"]')!;
function verify(url: string) {
  linkInput().value = url;
  linkInput().dispatchEvent(new Event('input'));
  button('验证并选择对话').click();
}
afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren(); });

it('selects a verified project link with no account catalog, reuses that exact transcript for export and keeps the index untouched', async () => {
  const { service } = await setup();
  const ctrl = new AbortController();
  const read = vi.fn<ConversationHistorySource['read']>(async id => ok(transcript(id)));
  const files: Blob[] = [];
  vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => { files.push(blob as Blob); return 'blob:fixture'; });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const locals = Array.from({ length: 7 }, (_, n) => metadata('local-' + n));
  mountExport(document.body, { ...service, listConversations: async () => ok(locals), history: { list: async () => offline, read } },
    {}, ctrl.signal);
  await vi.waitFor(() => expect(document.body.textContent).toContain('本地 7 · 账号 读取失败 · 文件 0'));
  verify('https://chatgpt.com/g/g-p-工作区/c/right-id/?model=x#turn');
  const select = document.querySelector<HTMLSelectElement>('[aria-label="导出会话"]')!;
  await vi.waitFor(() => expect(select.value).toBe('right-id'));
  expect(select.selectedOptions[0]!.textContent).toContain('已验证链接');
  expect(read).toHaveBeenCalledExactlyOnceWith('right-id', expect.anything(), 'account');
  verify('chatgpt.com/c/right-id');
  await vi.waitFor(() => expect(button('验证并选择对话').disabled).toBe(false));
  const format = document.querySelector<HTMLSelectElement>('[aria-label="文件格式"]')!;
  format.value = 'json'; format.dispatchEvent(new Event('change'));
  button('下载文件').click();
  await vi.waitFor(() => expect(files).toHaveLength(1));
  expect(JSON.parse(await files[0]!.text()).entries[1].text).toBe('已核对的回答');
  expect(read).toHaveBeenCalledTimes(1);
  expect(value(await service.listConversations())).toEqual([]);
  button('刷新账号列表').click();
  expect([...select.options].some(option => option.value === 'right-id')).toBe(false);
  verify('/c/right-id');
  await vi.waitFor(() => expect(select.value).toBe('right-id'));
  expect(read).toHaveBeenCalledTimes(2);
  ctrl.abort();
});

it('refuses foreign links, wrong record IDs, foreign messages and mismatched sources before listing a target', async () => {
  const ctrl = new AbortController();
  const read = vi.fn<ConversationHistorySource['read']>();
  const picker = createConversationPicker(document, { listConversations: async () => ok([]), history: { list: async () => offline, read } },
    '目标对话', undefined, ctrl.signal, () => {});
  document.body.append(picker.root); picker.start();
  for (const url of ['https://chatgpt.com.evil.test/c/x', 'https://chatgpt.com@evil.test/c/x',
    'https://user@chatgpt.com/c/x', 'https://chatgpt.com/share/x', 'http://chatgpt.com/c/x', '/g/a%2Fb/c/x', '/C/x']) verify(url);
  expect(read).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('请粘贴');
  const id = 'mine';
  for (const bad of [transcript('other'), { ...transcript(id), source: 'archive' as const },
    { ...transcript(id), messages: [message('other', 'a', '其他对话')] }]) {
    read.mockResolvedValueOnce(ok(bad)); verify('/c/' + id);
    await vi.waitFor(() => expect(button('验证并选择对话').disabled).toBe(false));
    expect(picker.choices.has(id)).toBe(false);
    expect(document.body.textContent).toContain('与链接中的对话不一致');
  }
  ctrl.abort();
});

it('shares the verification read but allows a later retry to get a newly completed assistant reply', async () => {
  const id = 'in-progress';
  const read = vi.fn<ConversationHistorySource['read']>()
    .mockResolvedValueOnce(ok({ ...transcript(id), messages: [message(id, 'q', '问题')] }))
    .mockResolvedValueOnce(ok(transcript(id)));
  const ctrl = new AbortController();
  const picker = createConversationPicker(document, { listConversations: async () => ok([]), history: { list: async () => offline, read } },
    '目标对话', undefined, ctrl.signal, () => {});
  document.body.append(picker.root); picker.start();
  verify('/c/' + id);
  await vi.waitFor(() => expect(picker.select.value).toBe(id));
  expect(value(await picker.readHistory(id, ctrl.signal, 'account')).messages).toHaveLength(1);
  expect(read).toHaveBeenCalledTimes(1);
  expect(value(await picker.readHistory(id, ctrl.signal, 'account')).messages).toHaveLength(2);
  expect(value(await picker.readHistory(id, ctrl.signal, 'account')).messages).toHaveLength(2);
  expect(read).toHaveBeenCalledTimes(2);
  ctrl.abort();
});

it('aborts outstanding link checks on account refresh, input replacement and view disposal, ignoring late responses', async () => {
  const ctrl = new AbortController();
  const done: ((result: Result<HistoryTranscript>) => void)[] = [];
  const read = vi.fn<ConversationHistorySource['read']>(() => new Promise(resolve => { done.push(resolve); }));
  const picker = createConversationPicker(document, { listConversations: async () => ok([]), history: { list: async () => offline, read } },
    '目标对话', undefined, ctrl.signal, () => {});
  document.body.append(picker.root); picker.start();
  verify('/c/old');
  button('刷新账号列表').click();
  expect(read.mock.calls[0]![1].aborted).toBe(true);
  done[0]!(ok(transcript('old')));
  verify('/c/interrupted');
  verify('/c/new');
  expect(read.mock.calls[1]![1].aborted).toBe(true);
  done[1]!(ok(transcript('interrupted')));
  done[2]!(ok(transcript('new')));
  await vi.waitFor(() => expect(picker.select.value).toBe('new'));
  expect([...picker.choices.keys()]).toEqual(['new']);
  verify('/c/closed');
  ctrl.abort();
  expect(read.mock.calls[3]![1].aborted).toBe(true);
  done[3]!(ok(transcript('closed')));
  await Promise.resolve();
  expect(picker.choices.has('closed')).toBe(false);
});
