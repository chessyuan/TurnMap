import { expect, it, vi } from 'vitest';
import { collectExport, collectHistoryExport } from '../../src/content/ui/export/document';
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

it('exports the verified active branch including responses missing from a user-only local index', async () => {
  const data = services();
  data.getIndex.mockResolvedValue(ok({ ...index, items: [index.items[0]!] }));
  const transcript = { source: 'account' as const, metadata: index.metadata, omittedParts: 0,
    messages: [q, { ...a, state: 'final' as const }] };
  const value = await collectHistoryExport(data, transcript, signal());
  if (!value.ok) throw Error(value.error.code);
  expect(value.value.entries.map(entry => [entry.ordinal, entry.text])).toEqual([[1, q.text], [2, a.text]]);
  expect(value.value.history).toMatchObject({ userCount: 1, assistantCount: 1, source: 'account' });
  expect(value.value.coverage).toBeNull();
  for (const format of ['markdown', 'json', 'html'] as const) {
    const file = serializeExport(value.value, format);
    expect(file.source).toContain('1 条用户消息和 1 条 AI 回答');
    expect(file.source).toContain(q.text);
    expect(file.source).toContain('第一段');
  }
  expect(data.readMessages).not.toHaveBeenCalled();
  expect(await collectHistoryExport(data, { ...transcript, messages: [q] }, signal())).toMatchObject({ ok: false });
  expect(await collectHistoryExport(data, { ...transcript, messages: [q, a] }, signal())).toMatchObject({ ok: false });
});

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
    expect(file.source).toContain('removed');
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
  expect(all.ok && all.value.entries[1]?.headings).toEqual(headings);
  expect(all.ok && all.value.bookmarks[0]?.note).toBe('<备注>');
  expect(all.ok && all.value.topics.map(topic => topic.id)).toEqual(['plan']);
  expect(all.ok && all.value.completeness).toContain('1 个收藏目标、0 条主题成员消息无法');
  const topics = await collectExport(services(), id, { kind: 'topics', topicId: 'plan' }, signal());
  expect(topics.ok && topics.value.topics[0]?.title).toBe('发布');
  const data = services();
  data.getCoverage.mockResolvedValueOnce(ok(count)).mockResolvedValueOnce(ok({ ...count, generation: 'rebuilt' }));
  expect(await collectExport(data, id, { kind: 'conversation' }, signal())).toMatchObject({ ok: false, error: { code: 'STALE_CURSOR' } });
  data.readMessages.mockResolvedValueOnce(ok({ ...count, revision: 5, messages: [q], nextCursor: null }));
  expect(await collectExport(data, id, { kind: 'conversation' }, signal())).toMatchObject({ ok: false, error: { code: 'STALE_CURSOR' } });
});

it('keeps annotations in a full export after clearing the index and states which targets lack text', async () => {
  const data = services();
  const cleared = { ...count, generation: 'cleared', revision: 5, messageCount: 0, loadedCount: 0, indexedCount: 0, pendingCount: 0 };
  data.getCoverage.mockResolvedValue(ok(cleared));
  data.getIndex.mockResolvedValue(ok({ ...index, ...cleared, items: [] }));
  const result = await collectExport(data, id, { kind: 'conversation' }, signal());
  if (!result.ok) throw Error(result.error.code);
  expect(result.value.entries).toEqual([]);
  expect(result.value.completeness).toContain('2 个收藏目标、2 条主题成员消息无法');
  expect(data.readMessages).not.toHaveBeenCalled();
  for (const format of ['markdown', 'html'] as const) {
    const file = serializeExport(result.value, format);
    expect(file.source).toContain('备注');
    expect(file.source).toContain('发布');
  }
});
