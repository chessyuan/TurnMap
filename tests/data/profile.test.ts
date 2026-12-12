import { IDBFactory } from 'fake-indexeddb';
import { expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type PromptDraft } from '../../src/shared';
import { message, setup, snapshot, value } from './helpers';
import { seedLegacyV3 } from './legacy-v3';

const draft: PromptDraft = { id: 'notes', title: ' 写会议纪要 ', category: ' 工作 ', body: '  保留缩进\n列出待办。', expectedUpdatedAt: null };

it('reads the 0.2.0 settings record and keeps its preferences when updating the search button', async () => {
  const { db, factory, service } = await setup();
  const legacy = { theme: 'dark', side: 'left', messageRole: 'assistant', railVisible: false, density: 'compact',
    previewEnabled: false, previewLength: 'short', openSearchShortcut: 'Ctrl+K', openSettingsShortcut: 'Alt+O' };
  const tx = db.transaction('profileSettings', 'readwrite');
  tx.objectStore('profileSettings').put(legacy, 'settings');
  await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error); });
  service.close();

  const reader = (await setup(factory)).service;
  const life = new AbortController(), updates = reader.watchSettings(life.signal);
  try {
    const initial = { ...legacy, searchButtonVisible: true, directoryBatchSize: 15, silentDirectoryRefresh: true };
    expect(value(await reader.getSettings())).toEqual(initial);
    expect((await updates.next()).value).toEqual({ ok: true, value: initial });
    const hidden = { ...initial, searchButtonVisible: false };
    expect(value(await reader.updateSettings({ searchButtonVisible: false }))).toEqual(hidden);
    expect((await updates.next()).value).toEqual({ ok: true, value: hidden });
    const visiblePreview = { ...hidden, previewEnabled: true };
    expect(value(await reader.updateSettings({ previewEnabled: true }))).toEqual(visiblePreview);
    expect((await updates.next()).value).toEqual({ ok: true, value: visiblePreview });
    const reopened = (await setup(factory)).service;
    expect(value(await reopened.getSettings())).toEqual(visiblePreview);
    expect(value(await reopened.resetSettings())).toEqual(DEFAULT_SETTINGS);
    expect((await updates.next()).value).toEqual({ ok: true, value: DEFAULT_SETTINGS });
  } finally {
    life.abort();
    await updates.return(undefined);
  }
});

it('persists an opt-out of silent refresh and rejects non-boolean changes', async () => {
  const { service, factory } = await setup();
  expect(value(await service.updateSettings({ silentDirectoryRefresh: false })).silentDirectoryRefresh).toBe(false);
  service.close();
  const reopened = (await setup(factory)).service;
  expect(await reopened.updateSettings({ silentDirectoryRefresh: 1 as unknown as boolean }))
    .toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
  expect(value(await reopened.getSettings()).silentDirectoryRefresh).toBe(false);
  reopened.close();
});

it('accepts integer directory sizes from 1 to 100 and preserves the last valid size', async () => {
  const { service } = await setup();
  for (const size of [1, 100, 22]) expect(value(await service.updateSettings({ directoryBatchSize: size })).directoryBatchSize).toBe(size);
  for (const size of [NaN, 0, -3, 4.5, 101]) {
    expect(await service.updateSettings({ directoryBatchSize: size })).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
  }
  expect(value(await service.getSettings()).directoryBatchSize).toBe(22);
  service.close();
});

it('merges settings patches across connections, emits committed changes and reset, and survives reopening', async () => {
  const a = await setup(), b = await setup(a.factory);
  const life = new AbortController();
  const changes = a.service.watchSettings(life.signal);
  try {
    expect((await changes.next()).value).toEqual({ ok: true, value: DEFAULT_SETTINGS });
    const next = changes.next();
    const first = value(await b.service.updateSettings({ openSearchShortcut: 'alt + ctrl + s', previewEnabled: false }));
    expect(first).toMatchObject({ openSearchShortcut: 'Ctrl+Alt+S', previewEnabled: false });
    expect((await next).value).toEqual({ ok: true, value: first });
    const writes = await Promise.all([a.service.updateSettings({ theme: 'dark' }), b.service.updateSettings({ side: 'left' })]);
    writes.forEach(value);
    const saved = value(await a.service.getSettings());
    expect(saved).toMatchObject({ ...first, theme: 'dark', side: 'left' });
    expect(await b.service.updateSettings({ openSearchShortcut: saved.openSettingsShortcut })).toMatchObject({ error: { code: 'INVALID_INPUT' } });
    expect(await b.service.updateSettings({ theme: 'auto' }, AbortSignal.abort())).toMatchObject({ error: { code: 'ABORTED' } });
    const reopened = await setup(a.factory);
    expect(value(await reopened.service.getSettings())).toEqual(saved);
    const afterWrites = await changes.next();
    expect(afterWrites.value).toEqual({ ok: true, value: saved });
    const resetting = changes.next();
    value(await reopened.service.resetSettings());
    expect((await resetting).value).toEqual({ ok: true, value: DEFAULT_SETTINGS });
    const waiting = changes.next();
    life.abort();
    expect((await waiting).value).toMatchObject({ error: { code: 'ABORTED' } });
    expect((await changes.next()).done).toBe(true);
  } finally {
    life.abort();
    await changes.return(undefined);
  }
});

it('protects edits, deletions and re-created prompt IDs across competing editors and equal clocks', async () => {
  const a = await setup(), b = await setup(a.factory);
  vi.spyOn(Date, 'now').mockReturnValue(1000);
  try {
    const saved = value(await a.service.saveProfileTemplate(draft));
    expect(saved).toEqual({ id: draft.id, title: '写会议纪要', category: '工作', body: draft.body, createdAt: 1000, updatedAt: 1000 });
    const base = { ...draft, expectedUpdatedAt: saved.updatedAt };
    const writes = await Promise.all([a.service.saveProfileTemplate({ ...base, title: '补充标题' }),
      b.service.saveProfileTemplate({ ...base, category: '个人' })]);
    expect(writes.filter(write => write.ok)).toHaveLength(1);
    expect(writes.find(write => !write.ok)).toMatchObject({ error: { code: 'ORDER_CONFLICT' } });
    const current = value(await b.service.listProfileTemplates())[0]!;
    expect(current.createdAt).toBe(saved.createdAt);
    expect(current.updatedAt).toBeGreaterThan(saved.updatedAt);
    expect(await a.service.removeProfileTemplate(saved.id, saved.updatedAt)).toMatchObject({ error: { code: 'ORDER_CONFLICT' } });
    expect(await a.service.saveProfileTemplate({ ...draft, body: '  ' })).toMatchObject({ error: { code: 'INVALID_INPUT' } });
    value(await b.service.removeProfileTemplate(saved.id, current.updatedAt));
    expect(await a.service.saveProfileTemplate({ ...base, title: '迟到的修改' })).toMatchObject({ error: { code: 'ORDER_CONFLICT' } });
    const again = value(await a.service.saveProfileTemplate(draft));
    expect(again.updatedAt).toBeGreaterThan(current.updatedAt);
    expect(await b.service.removeProfileTemplate(again.id, current.updatedAt)).toMatchObject({ error: { code: 'ORDER_CONFLICT' } });
    value(await a.service.removeProfileTemplate(again.id, again.updatedAt));
    value(await a.service.removeProfileTemplate(again.id, again.updatedAt));
    expect(value(await b.service.listProfileTemplates())).toEqual([]);
  } finally { vi.restoreAllMocks(); }
});

it('migrates the v3 profile in place and edits an existing uncategorized prompt independently of its conversation namesake', async () => {
  const factory = new IDBFactory();
  await seedLegacyV3(factory, 'turnmap');
  const { db, service } = await setup(factory);
  expect(db.version).toBe(4);
  expect(value(await service.getIndex('legacy'))).toMatchObject({ revision: 9, items: [{ messageId: 'reply' }],
    bookmarks: [{ note: 'v2 memo' }, { headingId: 'first', note: 'heading memo' }] });
  expect(value(await service.search({ conversationId: 'legacy', text: 'old', limit: 5 })).hits).toHaveLength(1);
  const [old] = value(await service.listProfileTemplates());
  expect(old).toMatchObject({ id: 'personal', body: 'Old body', createdAt: 3 });
  const saved = value(await service.saveProfileTemplate({ id: old!.id, body: old!.body, title: '改名', category: '研究', expectedUpdatedAt: old!.updatedAt }));
  service.close();
  const { service: reopened } = await setup(factory);
  expect(value(await reopened.listProfileTemplates())).toEqual([saved]);
  expect(value(await reopened.listTemplates('legacy'))).toMatchObject([{ id: 'personal', body: 'Scoped body' }]);
});

it('counts records and reports an origin-provided byte estimate or null when the estimate is unavailable', async () => {
  const { service } = await setup();
  value(await service.applySnapshot(snapshot('A', [message('A', 'm', '正文')])));
  value(await service.putBookmark({ conversationId: 'A', messageId: 'm' }, '读过'));
  value(await service.saveProfileTemplate(draft));
  vi.stubGlobal('navigator', { storage: { estimate: async () => ({ usage: 1024, quota: 4096 }) } });
  const counts = { conversationCount: 1, messageCount: 1, bookmarkCount: 1, promptCount: 1 };
  expect(value(await service.getDataUsage())).toEqual({ ...counts, usageBytes: 1024, quotaBytes: 4096 });
  vi.stubGlobal('navigator', { storage: { estimate: async () => { throw new Error('estimate unavailable'); } } });
  expect(value(await service.getDataUsage())).toEqual({ ...counts, usageBytes: null, quotaBytes: null });
});
