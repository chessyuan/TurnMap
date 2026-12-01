import { expect, it } from 'vitest';
import { buildDocument } from '../../src/shared/indexing/document';
import { message, setup, snapshot, value } from './helpers';

it('indexes title, heading, code and body, with AND, role filters, ranking, fuzzy recall and original UTF-16 offsets', async () => {
  const { service } = await setup();
  const id = 'a', query = (text: string) => ({ conversationId: id, text, limit: 20 });
  const ms = [
    message(id, '1', 'body only: alpha and retry'),
    message(id, '2', '# Ａlpha retry\n😀 Cafe\u0301 and ﬁle\n~~~js\nrunRetry(alpha)\n~~~', 'assistant'),
    message(id, '3', 'Retry index in inline \x60alphaRetry\x60.', 'assistant'),
    message(id, '4', 'Second Heading\n====\n指数索引 与检索'),
  ];
  value(await service.ingestAndIndex(snapshot(id, ms, 1, { metadata: { conversationId: id, url: 'https://chatgpt.com/c/a', title: 'TurnMap 架构记录' } })));
  const normal = value(await service.searchFullText(query('alpha retry')));
  expect(normal.hits.map((h) => h.messageId)).toEqual(['2', '3', '1']);
  expect(normal.hits.map((h) => h.messageNumber)).toEqual([2, 3, 1]);
  expect(value(await service.searchFullText({ ...query('alpha'), role: 'assistant' }, { field: 'heading' })).hits.map((h) => h.messageId)).toEqual(['2']);
  expect(value(await service.searchFullText(query('alpha'), { field: 'code' })).hits.map((h) => h.messageId)).toEqual(['2', '3']);
  expect(value(await service.searchFullText(query('second'), { field: 'heading' })).hits[0]?.messageId).toBe('4');
  expect(value(await service.searchFullText(query('指数 检索'))).hits[0]?.messageId).toBe('4');
  for (const [q, original] of [['café', 'Cafe\u0301'], ['file', 'ﬁle'], ['😀', '😀'], ['Ａlpha', 'Ａlpha']] as const) {
    const h = value(await service.searchFullText(query(q))).hits.find((x) => x.messageId === '2')!;
    const range = h.ranges[0]!;
    expect(h.excerpt.slice(range.start, range.end)).toBe(original);
  }
  expect(value(await service.searchFullText(query('retrz'))).hits).toHaveLength(0);
  expect(value(await service.searchFullText(query('retrz'), { fuzzy: true })).hits.map((h) => h.messageId)).toContain('1');
  expect(value(await service.searchFullText(query('alpha'), { sort: 'newest' })).hits.map((h) => h.messageId)).toEqual(['3', '2', '1']);
  expect(value(await service.searchConversationTitle(id, 'turnmap 架构'))?.conversationId).toBe(id);
  expect(value(await service.searchConversationTitle('other', 'turnmap'))).toBeNull();
  expect(value(await service.search(query('ＲＥＴＲＹ'))).hits).toEqual([]);
  expect(value(await service.search(query('alpha and retry'))).hits.map((h) => h.messageId)).toEqual(['1']);
  expect(value(await service.search(query('e'))).hits.some((h) => h.messageId === '2')).toBe(true);
});

it('indexes verified heading and code spans from plain DOM text and discards them when the text changes', async () => {
  const { service } = await setup();
  const m = message('A', 'x', 'Plain title\nrun()');
  const q = { conversationId: 'A', text: 'run', limit: 2 };
  value(await service.ingestAndIndex(snapshot('A', [m])));
  expect(value(await service.searchFullText(q, { field: 'code' })).hits).toHaveLength(0);
  const fields = { heading: [{ start: 0, end: 11 }], code: [{ start: 12, end: 17 }] };
  expect(await service.setMessageFields(m, 'other', fields)).toMatchObject({ error: { code: 'INVALID_INPUT' } });
  value(await service.setMessageFields(m, m.text, fields));
  expect(value(await service.getCoverage('A'))).toMatchObject({ pendingCount: 1, indexedCount: 0 });
  value(await service.resumeIndex('A'));
  expect(value(await service.searchFullText(q, { field: 'code' })).hits).toHaveLength(1);
  expect(value(await service.searchFullText({ ...q, text: 'title' }, { field: 'heading' })).hits).toHaveLength(1);
  value(await service.ingestAndIndex(snapshot('A', [{ ...m, text: 'run as plain body' }], 2)));
  expect(value(await service.searchFullText(q, { field: 'code' })).hits).toHaveLength(0);
});

it('keeps distant full-message highlights and accepts single insertion, deletion or substitution in fuzzy mode', async () => {
  const { service } = await setup();
  const text = 'cache ' + 'middle '.repeat(45) + 'adapter';
  value(await service.ingestAndIndex(snapshot('A', [message('A', 'x', text)])));
  for (const typo of ['adapXter', 'adater', 'adapxer']) {
    const q = { conversationId: 'A', limit: 4, text: 'cache ' + typo };
    const hit = value(await service.searchFullText(q, { fuzzy: true })).hits[0]!;
    expect(hit.messageRanges.map((r) => text.slice(r.start, r.end))).toEqual(['cache', 'adapter']);
    expect(hit.ranges.map((r) => hit.excerpt.slice(r.start, r.end))).toEqual(['cache']);
  }
  expect(value(await service.searchFullText({ conversationId: 'A', limit: 2, text: 'adxpxer' }, { fuzzy: true })).hits).toEqual([]);
});

it('binds cursors to revision, mode, query, role and conversation', async () => {
  const { service } = await setup();
  const q = { conversationId: 'A', text: 'common', limit: 1 };
  value(await service.ingestAndIndex(snapshot('A', ['a', 'b', 'c'].map((id) => message('A', id, 'common')))));
  const first = value(await service.searchFullText(q));
  const page = { ...q, cursor: first.nextCursor! };
  expect(value(await service.searchFullText(page)).hits[0]?.messageNumber).toBe(2);
  expect(await service.searchFullText({ ...page, text: 'COMMON x' })).toMatchObject({ error: { code: 'INVALID_INPUT' } });
  expect(await service.searchFullText({ ...page, role: 'assistant' })).toMatchObject({ error: { code: 'INVALID_INPUT' } });
  expect(await service.search(page)).toMatchObject({ error: { code: 'INVALID_INPUT' } });
  value(await service.deleteMessages('A', ['a'], 3));
  expect(await service.searchFullText(page)).toMatchObject({ error: { code: 'STALE_CURSOR' } });
});

it('loads 1,000 stable IDs, replays without reindexing and searches only indexed candidates', async () => {
  let analyzed = 0;
  const { service } = await setup(undefined, (m) => { analyzed++; return buildDocument(m); });
  const ms = Array.from({ length: 1000 }, (_, i) => message('large', 'm' + String(i).padStart(4, '0'),
    'common text ' + i + (i === 992 ? ' uniqueZEBRA' : ''), i % 2 ? 'assistant' : 'user'));
  const input = snapshot('large', ms);
  const q = { conversationId: 'large', text: 'zebra', limit: 10 };
  const saved = value(await service.applySnapshot(input));
  expect(value(await service.applySnapshot(input))).toEqual(saved);
  expect(value(await service.searchFullText(q))).toMatchObject({ hits: [], searchedMessageCount: 0, messageCount: 1000 });
  value(await service.runIndexBatch('large', 100));
  expect(value(await service.searchFullText(q))).toMatchObject({ hits: [], searchedMessageCount: 100,
    coverage: { loadedCount: 1000, indexedCount: 100, pendingCount: 900 } });
  value(await service.resumeIndex('large'));
  const found = value(await service.searchFullText({ ...q, role: 'user' }));
  expect(found).toMatchObject({ candidateCount: 1, searchedMessageCount: 500, hits: [{ messageNumber: 993, messageId: 'm0992' }] });
  expect(found.coverage.indexedCount).toBe(1000);
  value(await service.ingestAndIndex(input));
  expect(analyzed).toBe(1000);
  value(await service.ingestAndIndex(snapshot('large', [{ ...ms[992]!, text: 'updated narwhal' }], 2)));
  expect(analyzed).toBe(1001);
  expect(value(await service.searchFullText(q)).hits).toEqual([]);
  expect(value(await service.searchFullText({ ...q, text: 'narwhal' })).hits[0]?.messageNumber).toBe(993);
});
