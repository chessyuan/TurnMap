import { expect, it, vi } from 'vitest';
import { collectExport } from '../../src/content/ui/export/document';
import { serializeExport } from '../../src/content/ui/export/formats';
import type { ConversationIndex, ConversationMessage, FeatureDataService, IndexCoverage, Result } from '../../src/shared';

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const id = 'fixture';
const headings = [{ id: 'first', level: 2, text: '同名' }, { id: 'second', level: 2, text: '同名' }] as const;
const count: IndexCoverage = { conversationId: id, revision: 4, generation: 'initial', messageCount: 2,
  historyStartReached: false, loadedCount: 2, indexedCount: 1, pendingCount: 1, failedCount: 0 };
const q: ConversationMessage = { conversationId: id, messageId: 'q', role: 'user', state: 'final', text: '哪个版本？' };
const a: ConversationMessage = { conversationId: id, messageId: 'a', role: 'assistant', state: 'streaming',
  text: ['## 同名', '第一段', '~~~', '## 同名', '~~~', '## 同名', '<script>example()</script>'].join('\n'), headings };
const bookmark = { conversationId: id, messageId: 'a', headingId: 'second', note: '<备注>', tags: ['方案'], createdAt: 1, updatedAt: 3 };
const index: ConversationIndex = { ...count, metadata: { conversationId: id, title: '版本 / 选择', url: 'https://chatgpt.com/c/fixture' },
  items: [q, a].map(m => ({ ...m, preview: m.text, bookmark: null })), bookmarks: [bookmark, { ...bookmark, headingId: 'removed' }],
  topics: [{ id: 'plan', title: '发布', conversationId: id, messageIds: ['q', 'a'] }] };

function services() {
  const data = {
    getCoverage: vi.fn<FeatureDataService['getCoverage']>().mockResolvedValue(ok(count)),
    getIndex: vi.fn<FeatureDataService['getIndex']>().mockResolvedValue(ok(index)),
    readMessages: vi.fn<FeatureDataService['readMessages']>().mockImplementation(async request =>
      ok({ ...count, messages: request.cursor ? [a] : [q], nextCursor: request.cursor ? null : 'next' })),
    search: vi.fn<FeatureDataService['search']>().mockImplementation(async request =>
      ok({ ...count, hits: [{ ...(request.cursor ? q : a), excerpt: '命中', ranges: [{ start: 0, end: 2 }] }],
        nextCursor: request.role || request.cursor ? null : 'more' })),
  };
  return data;
}
const signal = () => new AbortController().signal;

it('exports only the selected repeated heading, retains unresolved notes and states coverage in every format', async () => {
  const result = await collectExport(services(), id, { kind: 'bookmarks' }, signal());
  if (!result.ok) throw Error(result.error.code);
  const doc = result.value;
  expect(doc.entries.map(entry => entry.text)).toEqual(['## 同名\n<script>example()</script>', null]);
  expect(doc.entries[0]?.bookmark?.tags).toEqual(['方案']);
  expect(doc.unresolvedCount).toBe(1);
  expect(doc.completeness).toContain('尚未确认对话开头');
  for (const format of ['markdown', 'html', 'json'] as const) {
    const file = serializeExport(doc, format);
    expect(file.filename).not.toContain('/');
    expect(file.source).toContain('待处理 1 条');
    expect(file.source).not.toContain('第一段');
  }
  const html = serializeExport(doc, 'html').source;
  expect(html).toContain('&lt;script&gt;'); expect(html).not.toContain('<script>');
  expect(JSON.parse(serializeExport(doc, 'json').source).coverage.historyStartReached).toBe(false);
});

it('uses actual repository and search cursors, preserving hit order, role and abstracts', async () => {
  const data = services();
  const result = await collectExport(data, id, { kind: 'search', text: '关键词' }, signal());
  if (!result.ok) throw Error(result.error.code);
  expect(data.search.mock.calls.map(([query]) => [query.cursor, query.role, query.text])).toEqual([
    [undefined, undefined, '关键词'], ['more', undefined, '关键词'],
  ]);
  expect(result.value.entries.map(entry => [entry.target.messageId, entry.hit?.excerpt])).toEqual([['a', '命中'], ['q', '命中']]);
  expect(data.readMessages).toHaveBeenCalledTimes(2);
  const filtered = await collectExport(data, id, { kind: 'search', text: '关键词', role: 'assistant' }, signal());
  expect(filtered.ok && filtered.value.entries.map(entry => entry.role)).toEqual(['assistant']);
  expect(data.search.mock.lastCall?.[0].role).toBe('assistant');
});

it('exports all known messages or just topic members and refuses mixed revisions or generations', async () => {
  const all = await collectExport(services(), id, { kind: 'conversation' }, signal());
  expect(all.ok && all.value.entries.map(row => row.text)).toEqual([q.text, a.text]);
  const topics = await collectExport(services(), id, { kind: 'topics', topicId: 'plan' }, signal());
  expect(topics.ok && topics.value.topics[0]?.title).toBe('发布');
  const data = services();
  data.getCoverage.mockResolvedValueOnce(ok(count)).mockResolvedValueOnce(ok({ ...count, generation: 'rebuilt' }));
  expect(await collectExport(data, id, { kind: 'conversation' }, signal())).toMatchObject({ ok: false, error: { code: 'STALE_CURSOR' } });
  data.readMessages.mockResolvedValueOnce(ok({ ...count, revision: 5, messages: [q], nextCursor: null }));
  expect(await collectExport(data, id, { kind: 'conversation' }, signal())).toMatchObject({ ok: false, error: { code: 'STALE_CURSOR' } });
});
