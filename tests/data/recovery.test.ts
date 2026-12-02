import { IDBFactory } from 'fake-indexeddb';
import { expect, it, vi } from 'vitest';
import { DATA_VERSION, openDatabase } from '../../src/background/database';
import { openDatabase as legacyOpen } from '../../src/data/database';
import { buildDocument } from '../../src/shared/indexing/document';
import { message, setup, snapshot, value } from './helpers';

it('aborts an in-flight index transaction without exposing partial documents or counts', async () => {
  const ctrl = new AbortController();
  let n = 0;
  const { service } = await setup(undefined, (m) => {
    if (++n === 2) ctrl.abort();
    return buildDocument(m);
  });
  const ms = ['1', '2', '3'].map((id) => message('C', id, 'token'));
  value(await service.applySnapshot(snapshot('C', ms)));
  expect(await service.runIndexBatch('C', 3, ctrl.signal)).toMatchObject({ error: { code: 'ABORTED' } });
  expect(value(await service.getCoverage('C'))).toMatchObject({ indexedCount: 0, pendingCount: 3, failedCount: 0 });
  expect(value(await service.searchFullText({ conversationId: 'C', limit: 4, text: 'token' })).hits).toEqual([]);
  expect(value(await service.resumeIndex('C')).indexedCount).toBe(3);
});

it('serializes concurrent windows and idempotent writes from independent connections', async () => {
  const a = await setup(), b = await setup(a.factory);
  const msg = message('C', 'base', 'common');
  value(await a.service.applySnapshot(snapshot('C', [msg])));
  const writes = await Promise.all([
    a.service.applySnapshot(snapshot('C', [message('C', 'first', 'first')], 2, { placement: { kind: 'before', anchorId: 'base' } })),
    b.service.applySnapshot(snapshot('C', [message('C', 'last', 'last')], 2, { placement: { kind: 'after', anchorId: 'base' } })),
  ]);
  writes.forEach(value);
  const before = value(await a.service.getIndex('C'))!;
  expect(before.items.map((i) => i.messageId)).toEqual(['first', 'base', 'last']);
  const [m1, m2] = await Promise.all([a.service.putBookmark(msg, 'same'), b.service.putBookmark(msg, 'same')]);
  expect(value(m1)).toEqual(value(m2));
  expect(value(await b.service.getIndex('C'))?.revision).toBe(before.revision + 1);
});

it('rejects stale deletion evidence and late unknown IDs after an authoritative reconciliation', async () => {
  const { service } = await setup();
  const live = message('C', 'live', 'alive');
  value(await service.applySnapshot(snapshot('C', [live], 1)));
  value(await service.reconcileMessageIds('C', ['live'], 20));
  expect(value(await service.reconcileMessageIds('C', [], 5))).toBe(0);
  expect(value(await service.deleteMessages('C', ['live'], 10))).toBe(0);
  value(await service.applySnapshot(snapshot('C', [live, message('C', 'late', 'stale queue')], 19)));
  expect(value(await service.getIndex('C'))?.items.map((i) => i.messageId)).toEqual(['live']);
  value(await service.applySnapshot(snapshot('C', [live, message('C', 'new', 'fresh')], 21)));
  expect(value(await service.getCoverage('C')).loadedCount).toBe(2);
});

it('reports a blocked schema upgrade and succeeds after the old connection is released', async () => {
  const factory = new IDBFactory();
  vi.stubGlobal('indexedDB', factory);
  const old = value(await legacyOpen());
  old.onversionchange = null;
  expect(await openDatabase(factory)).toMatchObject({ error: { code: 'STORAGE_BLOCKED' } });
  old.close();
  const upgraded = value(await openDatabase(factory));
  expect(upgraded.version).toBe(DATA_VERSION);
  upgraded.close();
});
