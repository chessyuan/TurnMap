import { BlobReader, TextWriter, ZipReader } from '@zip.js/zip.js/lib/zip-core-native.js';
import { expect, it, vi } from 'vitest';
import { buildHistoryZip, type BatchTarget } from '../../src/content/ui/export/batch';
import type { FeatureDataService, HistoryTranscript, Result } from '../../src/shared';

const target = (conversationId: string, source: BatchTarget['source'] = 'account'): BatchTarget =>
  ({ conversationId, source, title: '../同名对话' });
const available = (id: string, source: HistoryTranscript['source']): Result<HistoryTranscript> => ({ ok: true, value: {
  metadata: { conversationId: id, title: '../同名对话', url: 'https://chatgpt.com/c/' + id }, source, omittedParts: 0,
  messages: (['user', 'assistant'] as const).map(role => ({ conversationId: id, messageId: role,
    role, text: role === 'user' ? '真实提问' : '相应回答🎯', state: 'final' })),
} });
const absent: Result<never> = { ok: false, error: { code: 'NOT_FOUND', message: '这段会话已不存在。' } };
const dataFor = (read: NonNullable<FeatureDataService['history']>['read']): Pick<FeatureDataService, 'history' | 'getIndex'> =>
  ({ history: { read, list: async () => ({ ok: true, value: [] }) }, getIndex: async () => ({ ok: true, value: null }) });

it('writes compressed, distinct UTF-8 files plus a manifest identifying every success and failure', async () => {
  const read = vi.fn<NonNullable<FeatureDataService['history']>['read']>(async (id, _signal, source) =>
    id === 'missing' ? absent : available(id, source!));
  const updates = vi.fn();
  const result = await buildHistoryZip(dataFor(read), [target('one'), target('missing'), target('two', 'archive'), target('one')],
    'json', new AbortController().signal, updates);
  if (!result.ok || !result.value.blob) throw Error('Expected a ZIP');
  expect(read).toHaveBeenCalledTimes(3);
  expect(updates.mock.lastCall?.[0]).toMatchObject({ completed: 3, total: 3, succeeded: 2, failed: 1 });
  const reader = new ZipReader(new BlobReader(result.value.blob), { useWebWorkers: false });
  try {
    const files = new Map<string, string>();
    for (const entry of await reader.getEntries()) {
      if (!entry.directory) {
        expect(entry.compressionMethod).toBe(8);
        files.set(entry.filename, await entry.getData(new TextWriter(), { checkSignature: true }));
      }
    }
    const manifest = JSON.parse(files.get('manifest.json')!);
    expect(manifest).toMatchObject({ requested: 3, succeeded: 2, failed: 1, failures: [{ conversationId: 'missing' }] });
    expect(files.size).toBe(3);
    for (const saved of manifest.files) {
      expect(saved.path).not.toMatch(/[/\\]/u);
      expect(JSON.parse(files.get(saved.path)!).entries.map((e: { text: string }) => e.text)).toEqual(['真实提问', '相应回答🎯']);
    }
  } finally { await reader.close(); }
});

it('stops on cancel, never downloads an empty ZIP, and pauses account reads when throttled', async () => {
  const ctrl = new AbortController();
  const aborting = vi.fn(async () => { ctrl.abort(); return available('one', 'account'); });
  expect(await buildHistoryZip(dataFor(aborting), [target('one'), target('two')], 'html', ctrl.signal))
    .toMatchObject({ ok: false, error: { code: 'ABORTED' } });
  expect(aborting).toHaveBeenCalledTimes(1);
  const throttled = vi.fn(async (): Promise<Result<never>> => ({ ok: false, error: { code: 'BUSY', message: '请稍后重试。' } }));
  const failed = await buildHistoryZip(dataFor(throttled), [target('one'), target('two')], 'markdown', new AbortController().signal);
  expect(throttled).toHaveBeenCalledTimes(1);
  expect(failed).toMatchObject({ ok: true, value: { blob: null, succeeded: 0, failures: [
    { conversationId: 'one' }, { conversationId: 'two', reason: expect.stringContaining('未读取') },
  ] } });
});
