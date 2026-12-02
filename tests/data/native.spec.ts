import { build } from 'esbuild';
import type { BrowserContext, Page } from '@playwright/test';
import { expect, test } from '../support/extension';

type Checks = typeof import('./native-harness');

async function runInWorker<K extends keyof Checks>(name: K, page: Page, context: BrowserContext) {
  await page.route('https://chatgpt.com/**', (route) => route.fulfill({ contentType: 'text/html', body: '<main>fixture</main>' }));
  await page.goto('https://chatgpt.com/c/data-fixture');
  await expect(page.locator('turnmap-extension-root')).toHaveCount(1);
  const worker = context.serviceWorkers().find((w) => new URL(w.url()).pathname === '/background.js');
  if (!worker) throw new Error('Missing extension worker');
  const bundle = await build({ entryPoints: ['tests/data/native-harness.ts'], bundle: true, write: false,
    platform: 'browser', format: 'iife', globalName: 'TurnMapNativeChecks', target: 'es2022' });
  return worker.evaluate<Awaited<ReturnType<Checks[K]>>>(bundle.outputFiles[0]!.text + '\nTurnMapNativeChecks.' + name + '()');
}

test('migrates and resumes 1,000 real IndexedDB messages inside the extension worker', async ({ page, context }) => {
  const report = await runInWorker('runNativeChecks', page, context);
  expect(report).toMatchObject({ extension: 'TurnMap', protocol: 'chrome-extension:', before: 0, partial: 64,
    loaded: 1000, indexed: 1000, candidates: 1, number: 984, ranges: ['native', 'Ｚebra'] });
  console.info('Chromium IndexedDB QA:', JSON.stringify(report));
});

test('publishes one selected branch across native connections and restores its original searchable tail after reopening', async ({ page, context }) => {
  const report = await runInWorker('runNativeBranchChecks', page, context);
  expect(report.notification).toMatchObject({ ok: true, value: { items: [{ messageId: 'first' }, { messageId: 'edited' }], bookmarks: [] } });
  expect(report.whileAway.hits).toEqual([]);
  expect(report.restored).toMatchObject({ items: [{ messageId: 'first' }, { messageId: 'original' }, { messageId: 'original-tail' }],
    bookmarks: [{ messageId: 'original-tail', note: 'Keep this' }] });
  expect(report.search.hits.map(hit => hit.messageId)).toEqual(['original', 'original-tail']);
  expect(report.coverage).toMatchObject({ loadedCount: 3, indexedCount: 3, pendingCount: 0 });
  expect(report.repaired).toMatchObject({ items: [{ messageId: 'first' }, { messageId: 'new-answer' }, { messageId: 'new-tail' }], bookmarks: [] });
  expect(report.repairedCoverage).toMatchObject({ loadedCount: 3, indexedCount: 3, isComplete: false });
  expect(report.sparseReturn).toMatchObject({ items: [{ messageId: 'first' }, { messageId: 'old' }, { messageId: 'old-tail' }],
    bookmarks: [{ messageId: 'old-tail', note: 'Hidden, kept' }] });
});

test('upgrades the v3 store in real Chromium, shares profile preferences and keeps user annotations through an index clear', async ({ page, context }) => {
  const report = await runInWorker('runNativeFeatureChecks', page, context);
  expect(report.before).toMatchObject({ revision: 9, messageCount: 1, bookmarks: [{ messageId: 'reply' }, { headingId: 'first' }] });
  expect(report.published).toMatchObject({ ok: true, value: { theme: 'dark', side: 'left' } });
  expect(report.reopenedSettings).toMatchObject({ theme: 'dark', side: 'left' });
  expect(report.index).toMatchObject({ messageCount: 0, historyStartReached: false, items: [], bookmarks: report.before!.bookmarks, topics: report.before!.topics });
  expect(report.prompts).toMatchObject([{ id: 'personal', category: '工作', body: '新的正文', createdAt: 3 }]);
  expect(report.scopedPrompts).toMatchObject([{ id: 'personal', body: 'Scoped body' }]);
  expect(report.usage).toMatchObject({ conversationCount: 1, messageCount: 0, bookmarkCount: 2, promptCount: 1 });
  expect(report.usage.usageBytes).toEqual(expect.any(Number));
  expect(report.usage.quotaBytes).toBeGreaterThan(0);
  expect(report.after).toMatchObject({ messageCount: 0, bookmarkCount: 0, promptCount: 1 });
});

test('upgrades v2, edits independent heading targets and reopens committed topics in native IndexedDB', async ({ page, context }) => {
  const report = await runInWorker('runNativePanelChecks', page, context);
  expect(report.migrated).toMatchObject({ revision: 9, bookmarks: [{ messageId: 'reply', tags: ['v2'], note: 'v2 memo' }],
    topics: [{ id: 'a' }, { id: 'z', messageIds: ['reply'] }] });
  expect(report.search).toMatchObject({ revision: 9, hits: [{ messageId: 'reply', ordinal: 1 }] });
  const whole = { note: 'whole message', tags: ['v2'], createdAt: 4 };
  const surviving = { headingId: 'h-2', note: 'second edited', tags: ['second'] };
  expect(report.beforeDelete).toMatchObject({ items: [{ bookmark: whole,
    headings: [{ id: 'h-1', text: '小结' }, { id: 'h-2', text: '小结' }] }],
    bookmarks: [whole, { headingId: 'h-1', note: 'first edited', tags: ['z', 'a'] }, surviving] });
  expect(report.renamed).toEqual({ conversationId: 'legacy', revision: report.beforeDelete!.revision + 1,
    messageCount: 1, historyStartReached: true });
  expect(report.published).toMatchObject({ ok: true, value: { ...report.beforeDelete, ...report.renamed,
    topics: [{ id: 'a', title: 'A' }, { id: 'z', title: 'Last group', messageIds: ['reply'] }] } });
  expect(report.secondRename.revision).toBe(report.renamed.revision + 1);
  expect(report.reordered.revision).toBe(report.secondRename.revision + 1);
  expect(report.stale).toMatchObject({ ok: false, error: { code: 'ORDER_CONFLICT' } });
  expect(report.reopened).toEqual(report.afterDelete);
  expect(report.reopened).toMatchObject({ revision: report.reordered.revision + 1, bookmarks: [whole, surviving],
    items: [{ bookmark: whole }], topics: [{ id: 'z', title: 'Last group', messageIds: ['reply'] }, { id: 'a', title: 'First group' }] });
  expect(report.otherReopened).toEqual(report.otherBefore);
  expect(report.otherReopened).toMatchObject({ bookmarks: [{ headingId: 'h-1', note: 'other conversation', tags: ['other'] }],
    topics: [{ id: 'z', title: 'Other Z' }] });
});
