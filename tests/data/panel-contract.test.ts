import { IDBFactory } from 'fake-indexeddb';
import { expect, it } from 'vitest';
import type { BookmarkUpdate } from '../../src/shared';
import { DATA_VERSION } from '../../src/background/database';
import { message, setup, snapshot, value } from './helpers';
import { seedLegacyV2 } from './legacy-v2';

const headings = [
  { id: 'h-1', level: 2, text: '相同标题' },
  { id: 'h-2', level: 3, text: '相同标题' },
] as const;

it('upgrades a populated v2 in place with the same message key, revision, postings and legacy topic order', async () => {
  const factory = new IDBFactory();
  await seedLegacyV2(factory, 'turnmap');
  const { db, service } = await setup(factory);
  const tx = db.transaction(['bookmarks', 'headingBookmarks']);
  expect(db.version).toBe(DATA_VERSION);
  expect(tx.objectStore('bookmarks').keyPath).toEqual(['conversationId', 'messageId']);
  expect(tx.objectStore('headingBookmarks').keyPath).toEqual(['conversationId', 'messageId', 'headingId']);
  const old = value(await service.getIndex('legacy'))!;
  expect(old).toMatchObject({ revision: 9, messageCount: 1, historyStartReached: true,
    bookmarks: [{ messageId: 'reply', note: 'v2 memo', tags: ['v2'], createdAt: 4, updatedAt: 7 }],
    topics: [{ id: 'a', messageIds: [] }, { id: 'z', messageIds: ['reply'] }] });
  expect(old.items[0]?.bookmark).toEqual(old.bookmarks![0]);
  expect(old.items[0]).not.toHaveProperty('headings');
  expect(value(await service.search({ conversationId: 'legacy', text: 'old', limit: 5 }))).toMatchObject({
    revision: 9, hits: [{ messageId: 'reply', ordinal: 1 }],
  });
  expect(value(await service.recoverIndexes())).toEqual([]);
  value(await service.createTopic('legacy', 'b', 'After legacy topics'));
  expect(value(await service.listTopics('legacy')).map(topic => topic.id)).toEqual(['a', 'z', 'b']);
});

it('preserves missing heading observations, accepts explicit empty outlines and keeps indexed text searchable', async () => {
  const { service } = await setup();
  const msg = message('A', 'reply', 'body', 'assistant');
  const save = (m: typeof msg, at: number) => service.applySnapshot(snapshot('A', [m], at));
  const initial = value(await service.ingestAndIndex(snapshot('A', [msg])));
  expect(value(await service.getIndex('A'))!.items[0]).not.toHaveProperty('headings');
  const first = value(await save({ ...msg, headings }, 1));
  expect(first.revision).toBe(initial.revision + 1);
  expect(value(await save({ ...msg, headings }, 1))).toEqual(first);
  expect(value(await save(msg, 2))).toEqual(first);
  expect(value(await service.getMessage(msg))?.headings).toEqual(headings);
  expect(value(await service.getMessageIndexState(msg))).toBe('indexed');
  expect(value(await service.search({ conversationId: 'A', text: 'body', limit: 1 }))).toMatchObject({
    revision: first.revision, hits: [{ messageId: 'reply', ordinal: 1 }],
  });
  const edited = { ...msg, text: 'new body' };
  value(await save(edited, 3));
  expect(value(await service.readMessages({ conversationId: 'A', limit: 1 })).messages[0]?.headings).toEqual(headings);
  expect(await save({ ...edited, headings: [headings[0], headings[0]] }, 4)).toMatchObject({ error: { code: 'INVALID_INPUT' } });
  const empty = value(await save({ ...edited, headings: [] }, 5));
  expect(value(await save({ ...edited, headings }, 4))).toEqual(empty);
  expect(value(await save(edited, 6))).toEqual(empty);
  expect(value(await service.getIndex('A'))!.items[0]?.headings).toEqual([]);
});

it('commits independent same-label and whole-message bookmarks with concurrent partial edits', async () => {
  const a = await setup(), b = await setup(a.factory);
  const msg = { ...message('A', 'reply', 'body', 'assistant'), headings };
  const first = { conversationId: 'A', messageId: 'reply', headingId: headings[0].id };
  const second = { ...first, headingId: headings[1].id };
  value(await a.service.applySnapshot(snapshot('A', [msg])));
  const other = { ...msg, conversationId: 'B' };
  value(await b.service.applySnapshot(snapshot('B', [other])));
  const otherMark = value(await b.service.putBookmarkDetails({ ...first, conversationId: 'B' }, { tags: ['B'] }));
  const whole = value(await a.service.putBookmark(msg, 'whole'));
  const original = value(await a.service.putBookmarkDetails(first, { tags: [' z ', '', 'a', 'z', '   '] }));
  expect(original).toMatchObject({ ...first, note: '', tags: ['z', 'a'] });
  const both = await Promise.all([
    a.service.putBookmarkDetails(first, { note: 'edited' }),
    b.service.putBookmarkDetails(first, { tags: ['b', 'a'] }),
  ]);
  both.forEach(value);
  expect(value(await a.service.putBookmark(first, 'old writer'))).toMatchObject({
    ...first, note: 'old writer', tags: ['b', 'a'], createdAt: original.createdAt,
  });
  value(await b.service.putBookmarkDetails(second, { note: 'other', tags: ['own'] }));
  const before = value(await a.service.getIndex('A'))!;
  expect(before.items[0]).toMatchObject({ headings, bookmark: whole });
  expect(before.bookmarks).toHaveLength(3);
  expect(value(await a.service.putBookmarkDetails(second, { tags: [' own ', 'own'] }))).toEqual(
    before.bookmarks!.find(mark => mark.headingId === second.headingId));
  expect(await a.service.putBookmarkDetails(first, {} as BookmarkUpdate)).toMatchObject({ error: { code: 'INVALID_INPUT' } });
  expect(await a.service.putBookmarkDetails(first, { note: 'rolled back', tags: [1 as unknown as string] }))
    .toMatchObject({ error: { code: 'INVALID_INPUT' } });
  expect(value(await a.service.getIndex('A'))).toEqual(before);
  expect(value(await b.service.putBookmarkDetails(second, { tags: [] }))).toMatchObject({ note: 'other', tags: [] });
  value(await a.service.removeBookmark(first));
  const after = value(await b.service.getIndex('A'))!;
  expect(after.bookmarks).toHaveLength(2);
  expect(after.bookmarks).toContainEqual(whole);
  expect(after.bookmarks).toContainEqual(expect.objectContaining({ ...second, note: 'other', tags: [] }));
  value(await b.service.removeBookmark(first));
  expect(value(await a.service.getIndex('A'))).toEqual(after);
  expect(value(await b.service.listBookmarks('B'))).toEqual([otherMark]);
  a.service.close();
  b.service.close();
  const { service } = await setup(a.factory);
  expect(value(await service.getIndex('A'))).toEqual(after);
  value(await service.deleteMessages('A', [msg.messageId], 10));
  expect(value(await service.listBookmarks('A'))).toEqual([]);
  expect(value(await service.listBookmarks('B'))).toEqual([otherMark]);
  value(await service.deleteConversation('B'));
  expect(value(await service.listBookmarks('B'))).toEqual([]);
});

it('publishes topic summaries and full ordered projections at the committed revision', async () => {
  const a = await setup(), b = await setup(a.factory);
  const msg = { ...message('A', 'reply', 'body', 'assistant'), headings };
  value(await a.service.applySnapshot(snapshot('A', [msg])));
  const mark = value(await a.service.putBookmarkDetails({ ...msg, headingId: 'h-2' }, { note: 'second' }));
  value(await a.service.createTopic('A', 'z', 'First'));
  value(await a.service.createTopic('A', 'a', 'Second'));
  value(await a.service.setMessageTopics(msg, ['z']));
  value(await b.service.applySnapshot(snapshot('B', [])));
  value(await b.service.createTopic('B', 'z', 'separate'));
  value(await b.service.createTopic('B', 'foreign', 'foreign'));
  const other = value(await b.service.getIndex('B'));
  const control = new AbortController();
  const changes = a.service.watchIndex('A', control.signal);
  try {
    const initial = value(await a.service.getIndex('A'))!;
    expect((await changes.next()).value).toEqual({ ok: true, value: initial });
    expect(initial.topics?.map(t => t.id)).toEqual(['z', 'a']);
    const waiting = changes.next();
    const renamed = value(await b.service.renameTopic('A', 'a', '  Renamed  '));
    expect(renamed).toEqual({ conversationId: 'A', revision: initial.revision + 1, messageCount: 1, historyStartReached: false });
    const next = value(await a.service.getIndex('A'))!;
    expect((await waiting).value).toEqual({ ok: true, value: next });
    expect(next).toMatchObject({ ...renamed, items: [{ headings, bookmark: null }], bookmarks: [mark],
      topics: [{ id: 'z', messageIds: ['reply'] }, { id: 'a', title: 'Renamed' }] });
    expect(value(await b.service.renameTopic('A', 'a', 'Renamed'))).toEqual(renamed);
    expect(await b.service.renameTopic('A', 'absent', 'X')).toMatchObject({ error: { code: 'NOT_FOUND' } });
    expect(await b.service.renameTopic('A', 'a', '  ')).toMatchObject({ error: { code: 'INVALID_INPUT' } });
    for (const order of [['z', 'z'], ['a'], ['a', 'foreign']]) {
      expect(await b.service.reorderTopics('A', order, renamed.revision)).toMatchObject({ error: { code: 'INVALID_INPUT' } });
    }
    expect(await b.service.reorderTopics('A', ['a', 'z'], initial.revision)).toMatchObject({ error: { code: 'ORDER_CONFLICT' } });
    expect(value(await a.service.getIndex('A'))).toEqual(next);
    const reordered = value(await b.service.reorderTopics('A', ['a', 'z'], renamed.revision));
    const current = value(await a.service.getIndex('A'))!;
    expect(reordered.revision).toBe(renamed.revision + 1);
    expect(current).toMatchObject({ ...reordered, topics: [{ id: 'a' }, { id: 'z', messageIds: ['reply'] }] });
    expect((await changes.next()).value).toEqual({ ok: true, value: current });
    expect(value(await a.service.reorderTopics('A', ['a', 'z'], reordered.revision))).toEqual(reordered);
    expect(value(await b.service.getIndex('B'))).toEqual(other);
    a.service.close();
    b.service.close();
    const reopened = await setup(a.factory);
    expect(value(await reopened.service.getIndex('A'))).toEqual(current);
    value(await reopened.service.deleteTopic('A', 'a'));
    value(await reopened.service.createTopic('A', 'a', 'New topic'));
    expect(value(await reopened.service.listTopics('A')).map(t => t.id)).toEqual(['z', 'a']);
  } finally {
    control.abort();
    await changes.return(undefined);
  }
});

it('keeps a bookmarked heading addressable after an explicit empty outline and deletion of the whole-message mark', async () => {
  const { service } = await setup();
  const msg = { ...message('A', 'reply', 'body'), headings };
  const first = { conversationId: 'A', messageId: 'reply', headingId: 'h-1' };
  value(await service.applySnapshot(snapshot('A', [msg])));
  value(await service.putBookmarkDetails(first, { tags: ['shared'] }));
  value(await service.putBookmarkDetails(msg, { tags: ['shared'] }));
  expect(value(await service.listTags('A'))).toEqual([{ tag: 'shared', bookmarkCount: 2 }]);
  expect(value(await service.renameTag('A', 'shared', 'saved'))).toBe(2);
  value(await service.applySnapshot(snapshot('A', [{ ...msg, headings: [] }], 5)));
  expect(await service.putBookmarkDetails({ ...first, headingId: 'unknown' }, { note: 'missing' }))
    .toMatchObject({ error: { code: 'NOT_FOUND' } });
  expect(await service.removeBookmark({ ...first, headingId: '' })).toMatchObject({ error: { code: 'INVALID_INPUT' } });
  value(await service.removeBookmark(msg));
  const edited = value(await service.putBookmarkDetails(first, { note: 'still saved' }));
  expect(edited).toMatchObject({ ...first, note: 'still saved', tags: ['saved'] });
  expect(value(await service.getIndex('A'))).toMatchObject({ bookmarks: [edited], items: [{ bookmark: null, headings: [] }] });
  value(await service.removeBookmark(first));
  expect(value(await service.listBookmarks('A'))).toEqual([]);
});

it('allows only one concurrent change from the same topic revision', async () => {
  const a = await setup(), b = await setup(a.factory);
  value(await a.service.applySnapshot(snapshot('A', [])));
  value(await a.service.createTopic('A', 'x', 'X'));
  value(await a.service.createTopic('A', 'y', 'Y'));
  const revision = value(await a.service.getIndex('A'))!.revision;
  const results = await Promise.all([a.service, b.service].map(service => service.reorderTopics('A', ['y', 'x'], revision)));
  expect(results.filter(result => result.ok)).toHaveLength(1);
  expect(results.filter(result => !result.ok)).toMatchObject([{ error: { code: 'ORDER_CONFLICT' } }]);
  const committed = value(await b.service.getIndex('A'))!;
  expect(committed).toMatchObject({ revision: revision + 1, topics: [{ id: 'y' }, { id: 'x' }] });
  expect(await a.service.reorderTopics('A', ['x', 'y'], committed.revision, AbortSignal.abort()))
    .toMatchObject({ error: { code: 'ABORTED' } });
  expect(value(await a.service.getIndex('A'))).toEqual(committed);
});
