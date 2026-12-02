// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { mountExport } from '../../../src/content/ui/export';
import type { ConversationHistorySource, HistoryTranscript, Result } from '../../../src/shared';
import { message, setup, snapshot, value } from '../../data/helpers';

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const metadata = (id: string) => ({ conversationId: id, title: '会话 ' + id, url: 'https://chatgpt.com/c/' + id });
const unavailable: Result<never> = { ok: false, error: { code: 'UNAVAILABLE', message: '当前账号不可用。' } };
const transcript = (id: string, source: HistoryTranscript['source']): HistoryTranscript => ({
  metadata: metadata(id), source, omittedParts: 0,
  messages: [message(id, 'q', '第一条用户消息'), message(id, 'a', '完整的 AI 消息', 'assistant')],
});
const select = (label: string) => document.querySelector<HTMLSelectElement>('[aria-label="' + label + '"]')!;
function change(label: string, choice: string) {
  const control = select(label);
  control.value = choice; control.dispatchEvent(new Event('change'));
}
function capture() {
  const blobs: Blob[] = [];
  vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => { blobs.push(blob as Blob); return 'blob:turnmap-test'; });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  return blobs;
}
const submit = () => document.querySelector<HTMLButtonElement>('button[type=submit]')!;
afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren(); });

it('downloads the verified account transcript for a conversation which has never been indexed on this device', async () => {
  const { service } = await setup();
  const id = 'account-only';
  const getCoverage = vi.spyOn(service, 'getCoverage');
  const read = vi.fn<ConversationHistorySource['read']>(async () => ok(transcript(id, 'account')));
  const history = { list: async () => ok([metadata(id)]), read };
  const ctrl = new AbortController();
  const files = capture();
  mountExport(document.body, { ...service, history }, { conversationId: id }, ctrl.signal);
  await vi.waitFor(() => expect(submit().disabled).toBe(false));
  expect(select('导出范围').value).toBe('conversation');
  change('文件格式', 'json');
  submit().click();
  await vi.waitFor(() => expect(files).toHaveLength(1));
  const output = JSON.parse(await files[0]!.text());
  expect(output.entries.map((entry: { text: string }) => entry.text)).toEqual(['第一条用户消息', '完整的 AI 消息']);
  expect(output.history).toMatchObject({ source: 'account', userCount: 1, assistantCount: 1 });
  expect(output.coverage).toBe(null);
  expect(read).toHaveBeenCalledWith(id, expect.anything(), 'account');
  expect(getCoverage).not.toHaveBeenCalled();
  ctrl.abort();
});

it('keeps complete-read errors visible and only downloads local content after an explicit scope change', async () => {
  const { service } = await setup();
  const id = 'local-only';
  value(await service.ingestAndIndex(snapshot(id, [message(id, 'q', '本机已收录的一条消息')])));
  const readMessages = vi.spyOn(service, 'readMessages');
  const history = { list: async () => unavailable, read: vi.fn<ConversationHistorySource['read']>(async () => unavailable) };
  const ctrl = new AbortController();
  const files = capture();
  mountExport(document.body, { ...service, history }, { conversationId: id }, ctrl.signal);
  await vi.waitFor(() => expect(submit().disabled).toBe(false));
  change('文件格式', 'json');
  submit().click();
  await vi.waitFor(() => expect(document.body.textContent).toContain('完整对话读取失败。当前账号不可用。'));
  expect(files).toHaveLength(0);
  expect(readMessages).not.toHaveBeenCalled();
  change('导出范围', 'indexed');
  await vi.waitFor(() => expect(submit().disabled).toBe(false));
  submit().click();
  await vi.waitFor(() => expect(files).toHaveLength(1));
  const output = JSON.parse(await files[0]!.text());
  expect(output.entries[0].text).toBe('本机已收录的一条消息');
  expect(output.coverage.messageCount).toBe(1);
  expect(history.read).toHaveBeenCalledTimes(1);
  ctrl.abort();
});

it('prefers an imported archive, supports choosing the account, and discards a read after its source changes', async () => {
  const { service } = await setup();
  const id = 'both';
  let resolveAccount!: (result: Result<HistoryTranscript>) => void;
  const read = vi.fn<ConversationHistorySource['read']>(async (_id, _signal, source) => {
    if (source === 'account') return new Promise(resolve => { resolveAccount = resolve; });
    return ok(transcript(id, 'archive'));
  });
  const history = { list: async () => ok([metadata(id)]), listFiles: () => [metadata(id)], read };
  const ctrl = new AbortController();
  const files = capture();
  mountExport(document.body, { ...service, history }, { conversationId: id }, ctrl.signal);
  await vi.waitFor(() => expect(select('完整对话来源').options.length).toBe(2));
  expect(select('完整对话来源').value).toBe('archive');
  change('文件格式', 'json');
  change('完整对话来源', 'account');
  submit().click();
  const first = read.mock.calls[0]!;
  expect(first[2]).toBe('account');
  change('完整对话来源', 'archive');
  expect(first[1].aborted).toBe(true);
  expect(submit().disabled).toBe(false);
  submit().click();
  resolveAccount(ok(transcript(id, 'account')));
  await vi.waitFor(() => expect(files).toHaveLength(1));
  expect(JSON.parse(await files[0]!.text()).history.source).toBe('archive');
  ctrl.abort();
});

it('keeps a running account export when background pagination recognizes the same locally selected ID', async () => {
  const { service } = await setup();
  const id = 'pending-catalog';
  value(await service.ingestAndIndex(snapshot(id, [message(id, 'q', '本地窗口')])));
  let listed!: (value: Result<ReturnType<typeof metadata>[]>) => void;
  let finished!: (value: Result<HistoryTranscript>) => void;
  const read = vi.fn<ConversationHistorySource['read']>(() => new Promise(resolve => { finished = resolve; }));
  const history: ConversationHistorySource = {
    list: () => new Promise(resolve => { listed = resolve; }), read,
  };
  const ctrl = new AbortController();
  const files = capture();
  mountExport(document.body, { ...service, history }, { conversationId: id }, ctrl.signal);
  await vi.waitFor(() => expect(submit().disabled).toBe(false));
  submit().click();
  listed(ok([metadata(id)]));
  await vi.waitFor(() => expect(select('导出会话').selectedOptions[0]!.textContent).toContain('本地、账号'));
  expect(read.mock.calls[0]![1].aborted).toBe(false);
  finished(ok(transcript(id, 'account')));
  await vi.waitFor(() => expect(files).toHaveLength(1));
  ctrl.abort();
});

it('makes an archive-only chat selectable and refuses to download a partial transcript as complete', async () => {
  const { service } = await setup();
  const id = 'incomplete-file';
  const read = vi.fn<ConversationHistorySource['read']>(async () => ok({ ...transcript(id, 'archive'),
    messages: [message(id, 'q', '只有问题')] }));
  const history = { list: async () => unavailable, listFiles: () => [metadata(id)], read };
  const ctrl = new AbortController();
  const files = capture();
  mountExport(document.body, { ...service, history }, { conversationId: id }, ctrl.signal);
  await vi.waitFor(() => expect(submit().disabled).toBe(false));
  expect(select('完整对话来源').value).toBe('archive');
  submit().click();
  await vi.waitFor(() => expect(document.body.textContent).toContain('没有已完成的公开 AI 回答'));
  expect(files).toHaveLength(0);
  change('导出范围', 'indexed');
  await vi.waitFor(() => expect(document.body.textContent).toContain('尚无本地索引'));
  expect(submit().disabled).toBe(true);
  ctrl.abort();
});
