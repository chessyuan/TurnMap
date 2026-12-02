import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import type { Page } from '@playwright/test';
import { expect, test } from '../support/extension';
import { DEFAULT_SETTINGS, type MountPanel } from '../../src/shared';

declare global {
  interface Window {
    TurnMapRailQA: { mountRail: MountPanel };
    turnMapRailTestLifetime: AbortController;
  }
}

let bundle: string;
test.beforeAll(async () => {
  const result = await build({ entryPoints: [resolve('tests/ui-panel/harness.ts')], format: 'iife',
    bundle: true, write: false, target: 'es2022' });
  bundle = result.outputFiles[0]!.text;
});
test.beforeEach(async ({ page }) => {
  await page.route('https://turnmap-panel.example/**', route => route.fulfill({
    contentType: 'text/html', body: '<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><main style="height:150vh"><button id="chat">主聊天</button></main><div id="panel-host"></div>',
  }));
  await page.goto('https://turnmap-panel.example/');
  await page.addScriptTag({ content: bundle });
});
const open = (page: Page) => page.getByRole('button', { name: '打开对话导航' }).click();
const view = (page: Page, name: string) => page.getByRole('tab', { name, exact: true }).click();
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function expandAnswer(page: Page) {
  await view(page, '目录');
  await button(page, '展开 如何安排发布？').click();
  await button(page, '展开 发布方案').click();
  await button(page, '展开 实施步骤').click();
}

test('starts collapsed, supports keyboard navigation, and fits phone, tablet and desktop without moving chat', async ({ page }, info) => {
  const chat = page.getByRole('button', { name: '主聊天' });
  for (const [width, height] of [[320, 568], [568, 320], [768, 1024], [1440, 900]] as const) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: width === 320 ? 'dark' : 'light' });
    const before = await chat.boundingBox();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await open(page);
    await expect(page.getByRole('searchbox', { name: '搜索对话' })).toBeFocused();
    const box = (await page.getByRole('dialog').boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(box.y + box.height).toBeLessThanOrEqual(height);
    expect(await chat.boundingBox()).toEqual(before);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole('tab', { name: '搜索' }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('tab', { name: '目录' })).toHaveAttribute('aria-selected', 'true');
    if (width === 320 || width === 1440) {
      await page.evaluate(() => window.turnMapPanelTest.reading.publish({ ok: true,
        value: { conversationId: 'panel-fixture', messageId: 'a1', headingId: 'check' } }));
      await expect(page.locator('[aria-current="location"]')).toContainText('验收清单');
      await page.getByRole('dialog').screenshot({ path: info.outputPath('toc-' + width + '.png') });
    }
    await page.keyboard.press('Escape');
    await expect(button(page, '打开对话导航')).toBeFocused();
    // Reset to search for the next viewport by mounting a new conversation UI.
    await page.evaluate(() => window.mountTurnMapTest());
  }
  await open(page);
  await chat.click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('hides the floating search button independently and keeps keyboard access and focus restoration', async ({ page }) => {
  const launcher = button(page, '打开对话导航');
  const chat = button(page, '主聊天');
  const input = page.getByRole('searchbox', { name: '搜索对话' });
  await expect(launcher).toBeVisible();
  await page.evaluate(() => window.turnMapPanelTest.setPreferences({ railVisible: false }));
  await expect(launcher).toBeVisible();
  await page.evaluate(() => window.turnMapPanelTest.setPreferences({ searchButtonVisible: false, railVisible: true }));
  await expect(page.locator('.tm-launch')).toBeHidden();
  await expect(launcher).toHaveCount(0);

  await chat.focus();
  await page.evaluate(() => window.turnMapPanelTest.controller.openSearch());
  await expect(input).toBeFocused();
  await input.fill('发布');
  await page.evaluate(() => window.turnMapPanelTest.setPreferences({ searchButtonVisible: true }));
  await expect(launcher).toHaveCount(0);
  await page.evaluate(() => window.turnMapPanelTest.setPreferences({ searchButtonVisible: false }));
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('发布');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(launcher).toHaveCount(0);
  await expect(chat).toBeFocused();

  await page.evaluate(() => window.turnMapPanelTest.setPreferences({ searchButtonVisible: true, railVisible: false }));
  await open(page);
  await page.evaluate(() => window.turnMapPanelTest.setPreferences({ searchButtonVisible: false }));
  await expect(input).toHaveValue('发布');
  await button(page, '关闭对话导航').click();
  await expect(launcher).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => Boolean(window.turnMapPanelTest.root.activeElement))).toBe(false);
  // A settings record saved by the previous version does not contain this field.
  await page.evaluate(settings => {
    Reflect.deleteProperty(settings, 'searchButtonVisible');
    window.turnMapPanelTest.controller.setPreferences(settings);
  }, DEFAULT_SETTINGS);
  await expect(launcher).toBeVisible();
});

test('opens and focuses search from the controller and passes the effective query and role to options', async ({ page }) => {
  const input = page.getByRole('searchbox', { name: '搜索对话' });
  const role = page.getByLabel('筛选角色');
  const exportResults = button(page, '导出搜索结果');
  await page.evaluate(() => window.turnMapPanelTest.controller.openSearch());
  await expect(input).toBeFocused();
  await input.fill('   ');
  await expect(exportResults).toHaveCount(0);
  await input.fill(' 发布 ');
  await role.selectOption('user');
  await page.evaluate(() => window.turnMapPanelTest.setPreferences({ messageRole: 'assistant' }));
  await expect(role).toBeDisabled();
  await expect(role).toHaveValue('assistant');
  await expect.poll(() => page.evaluate(() => window.turnMapPanelTest.requests.at(-1))).toEqual({
    conversationId: 'panel-fixture', text: '发布', role: 'assistant', limit: 30,
  });
  await exportResults.click();
  expect(await page.evaluate(() => window.turnMapPanelTest.options.calls.at(-1))).toEqual(
    ['export', { conversationId: 'panel-fixture', query: ' 发布 ', role: 'assistant' }]);
  await view(page, '主题');
  await expect(exportResults).toHaveCount(0);
  await button(page, '插件设置').click();
  expect(await page.evaluate(() => window.turnMapPanelTest.options.calls.at(-1))).toEqual(
    ['settings', { conversationId: 'panel-fixture' }]);
  await page.evaluate(() => window.turnMapPanelTest.controller.openSearch());
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(' 发布 ');
  await page.evaluate(() => window.turnMapPanelTest.setPreferences({ messageRole: 'all' }));
  await expect(role).toBeEnabled();
  await expect(role).toHaveValue('user');
  await role.selectOption('');
  await page.evaluate(() => {
    window.turnMapPanelTest.options.result = { ok: false, error: { code: 'UNAVAILABLE', message: '打开选项页失败。' } };
  });
  await exportResults.click();
  expect(await page.evaluate(() => window.turnMapPanelTest.options.calls.at(-1))).toEqual(
    ['export', { conversationId: 'panel-fixture', query: ' 发布 ' }]);
  await expect(page.getByRole('status')).toContainText('打开选项页失败');
  await page.evaluate(() => {
    window.turnMapPanelTest.options.result = new Error('disconnected');
  });
  await exportResults.click();
  await expect(page.getByRole('status')).toContainText('无法打开导出页面');
  await page.evaluate(() => {
    window.turnMapPanelTest.lifetime.abort();
    window.turnMapPanelTest.controller.openSearch();
  });
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('filters navigation live while preserving bookmark records, topic membership and original message ordinals', async ({ page }) => {
  await page.evaluate(() => {
    const f = window.turnMapPanelTest;
    const base = { conversationId: f.index.conversationId, note: '', createdAt: 1, updatedAt: 1 };
    f.publish({ bookmarks: [{ ...base, messageId: 'q1' }, { ...base, messageId: 'a1', headingId: 'plan' }] });
    f.reading.publish({ ok: true, value: { conversationId: f.index.conversationId, messageId: 'q1' } });
  });
  await open(page);
  await view(page, '目录');
  await page.getByLabel('筛选角色').selectOption('user');
  await page.evaluate(() => window.turnMapPanelTest.setPreferences({ messageRole: 'assistant' }));
  await expect(button(page, '定位到 如何安排发布？')).toHaveCount(0);
  await expect(button(page, '定位到 发布方案')).toContainText('AI · 第 2 条');
  await expect(button(page, '定位到 风险说明')).toContainText('AI · 第 4 条');
  await view(page, '收藏');
  await expect(button(page, '定位到 实施步骤')).toBeVisible();
  await expect(button(page, '定位到 如何安排发布？')).toHaveCount(0);
  await expect(button(page, '取消收藏当前节点 如何安排发布？')).toHaveCount(0);
  await page.evaluate(() => window.turnMapPanelTest.setPreferences({ messageRole: 'user' }));
  await expect(button(page, '定位到 如何安排发布？')).toBeVisible();
  await expect(button(page, '定位到 实施步骤')).toHaveCount(0);
  await view(page, '主题');
  const topic = page.getByRole('region', { name: '发布', exact: true });
  await button(page, '展开主题 发布').click();
  await expect(topic.getByRole('button', { name: '定位到 如何安排发布？' })).toBeVisible();
  await expect(topic.getByRole('button', { name: '定位到 风险说明' })).toHaveCount(0);
  await page.evaluate(() => window.turnMapPanelTest.setPreferences({ messageRole: 'assistant' }));
  await expect(topic).toContainText('3 条消息 · 第 1–4 条');
  await expect(topic.getByRole('button', { name: '定位到 如何安排发布？' })).toHaveCount(0);
  await expect(topic.getByRole('button', { name: '定位到 风险说明' })).toContainText('AI · 第 4 条');
  await page.evaluate(() => window.turnMapPanelTest.setPreferences({ messageRole: 'all' }));
  await view(page, '收藏');
  await expect(button(page, '定位到 如何安排发布？')).toBeVisible();
  await expect(button(page, '定位到 实施步骤')).toBeVisible();
  await view(page, '目录');
  await expect(page.getByLabel('筛选角色')).toHaveValue('user');
  expect(await page.evaluate(() => window.turnMapPanelTest.writes.length)).toBe(0);
});

test('honors explicit and automatic color schemes and moves the launcher and drawer on both screen edges', async ({ page }) => {
  const layer = page.locator('.tm-panel-layer');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(layer).toHaveCSS('color', 'rgb(224, 230, 238)');
  await page.evaluate(() => document.documentElement.classList.add('light'));
  await expect(layer).toHaveCSS('color-scheme', 'light');
  await page.evaluate(() => window.turnMapPanelTest.setPreferences({ theme: 'dark' }));
  await expect(layer).toHaveCSS('color-scheme', 'dark');
  await page.evaluate(() => {
    document.documentElement.className = 'dark';
    window.turnMapPanelTest.setPreferences({ theme: 'light' });
  });
  await expect(layer).toHaveCSS('color-scheme', 'light');
  await page.evaluate(() => window.turnMapPanelTest.setPreferences({ theme: 'auto' }));
  await expect(layer).toHaveCSS('color-scheme', 'dark');

  const launcher = button(page, '打开对话导航');
  const dialog = page.getByRole('dialog');
  for (const [width, height] of [[320, 568], [568, 320], [1280, 720]] as const) {
    await page.setViewportSize({ width, height });
    const chat = await button(page, '主聊天').boundingBox();
    await page.evaluate(() => window.turnMapPanelTest.setPreferences({ side: 'left' }));
    expect((await launcher.boundingBox())!.x).toBe(height <= 400 ? 42 : 12);
    await open(page);
    const left = (await dialog.boundingBox())!;
    expect(left.x).toBe(width <= 480 ? 6 : 12);
    expect(left.y + left.height).toBeLessThanOrEqual(height);
    await page.evaluate(() => window.turnMapPanelTest.setPreferences({ side: 'right' }));
    const right = (await dialog.boundingBox())!;
    expect(width - right.x - right.width).toBe(left.x);
    expect(right.width).toBe(left.width);
    expect(await button(page, '主聊天').boundingBox()).toEqual(chat);
    await button(page, '关闭对话导航').click();
    const closed = (await launcher.boundingBox())!;
    expect(width - closed.x - closed.width).toBe(height <= 400 ? 42 : 12);
  }
});

test('expands nested headings, locates duplicate labels by stable ID and follows the real reading feed', async ({ page }) => {
  await open(page);
  await view(page, '目录');
  await expect(button(page, '定位到 发布方案')).toHaveCount(0);
  await expandAnswer(page);
  const same = button(page, '定位到 验收清单');
  await expect(same).toHaveCount(2);
  await same.first().click();
  expect(await page.evaluate(() => window.turnMapPanelTest.jumps)).toEqual([
    { conversationId: 'panel-fixture', messageId: 'a1', headingId: 'check' },
  ]);
  await expect(page.locator('[aria-current="location"]')).toHaveCount(0);
  await page.evaluate(() => window.turnMapPanelTest.reading.publish({ ok: true,
    value: { conversationId: 'panel-fixture', messageId: 'a1', headingId: 'check-again' } }));
  await expect(same.last()).toHaveAttribute('aria-current', 'location');
  await page.evaluate(() => window.turnMapPanelTest.reading.publish({ ok: true, value: null }));
  await expect(page.locator('[aria-current="location"]')).toHaveCount(0);
  await button(page, '折叠 如何安排发布？').click();
  await expect(same).toHaveCount(0);
  await page.getByRole('searchbox', { name: '筛选目录' }).fill('验收');
  await page.getByLabel('筛选角色').selectOption('assistant');
  await expect(same).toHaveCount(2);
  await expect(button(page, '定位到 如何安排发布？')).toHaveCount(0);
  expect(await page.evaluate(() => window.turnMapPanelTest.requests.length)).toBe(0);
});

test('uses SearchService for role-filtered, paged results, range highlights and stale response handling', async ({ page }) => {
  await open(page);
  const input = page.getByRole('searchbox', { name: '搜索对话' });
  await input.fill('旧查询');
  await expect.poll(() => page.evaluate(() => window.turnMapPanelTest.requests.length)).toBe(1);
  await page.getByLabel('筛选角色').selectOption('assistant');
  await input.fill('发布');
  await expect.poll(() => page.evaluate(() => window.turnMapPanelTest.requests.at(-1)?.text)).toBe('发布');
  const request = await page.evaluate(() => window.turnMapPanelTest.requests.at(-1));
  expect(request).toEqual({ conversationId: 'panel-fixture', text: '发布', role: 'assistant', limit: 30 });
  await page.evaluate(() => {
    const f = window.turnMapPanelTest;
    f.reply(f.requests.length - 1, { ok: true, value: { ...f.index, nextCursor: 'page-2',
      hits: [{ conversationId: f.index.conversationId, messageId: 'a1', role: 'assistant', excerpt: '🤝<b>发布</b>方案', ranges: [{ start: 5, end: 7 }] }] } });
    f.reply(0, { ok: false, error: { code: 'UNAVAILABLE', message: '旧错误' } });
  });
  await expect(page.locator('mark')).toHaveText('发布');
  await expect(page.getByRole('tabpanel')).toContainText('🤝<b>发布</b>方案');
  await expect(page.getByRole('tabpanel')).not.toContainText('旧错误');
  await button(page, '定位到搜索结果 AI · 第 2 条').click();
  expect(await page.evaluate(() => window.turnMapPanelTest.jumps[0])).toEqual({ conversationId: 'panel-fixture', messageId: 'a1' });
  await button(page, '加载更多搜索结果').click();
  expect(await page.evaluate(() => window.turnMapPanelTest.requests.at(-1)?.cursor)).toBe('page-2');
  await page.evaluate(() => {
    const f = window.turnMapPanelTest;
    f.reply(f.requests.length - 1, { ok: true, value: { ...f.index, nextCursor: null,
      hits: [{ conversationId: f.index.conversationId, messageId: 'a2', ordinal: 4, role: 'assistant', excerpt: '发布风险', ranges: [{ start: 0, end: 2 }] }] } });
  });
  await expect(button(page, '定位到搜索结果 AI · 第 4 条')).toBeVisible();
  await expect(page.locator('mark')).toHaveCount(2);
  await input.fill('不存在');
  await expect.poll(() => page.evaluate(() => window.turnMapPanelTest.requests.at(-1)?.text)).toBe('不存在');
  await page.evaluate(() => {
    const f = window.turnMapPanelTest;
    f.reply(f.requests.length - 1, { ok: true, value: { ...f.index, nextCursor: null, hits: [] } });
  });
  await expect(page.getByRole('tabpanel')).toContainText('没有匹配结果');
});

test('saves a heading, edits notes and tags and removes only the selected committed target', async ({ page }) => {
  await page.evaluate(() => {
    const f = window.turnMapPanelTest;
    const base = { conversationId: f.index.conversationId, messageId: 'a1', note: '保留', tags: [], createdAt: 1, updatedAt: 1 };
    f.publish({ bookmarks: [base, { ...base, headingId: 'check-again' }] });
  });
  await open(page);
  await expandAnswer(page);
  const star = button(page, '收藏 验收清单');
  await star.click();
  await expect(star).toBeDisabled();
  await expect(star).toHaveAttribute('aria-pressed', 'false');
  await page.evaluate(() => window.turnMapPanelTest.writes[0]!(false));
  await expect(page.getByRole('status')).toContainText('数据已变更');
  await star.click();
  const ref = { conversationId: 'panel-fixture', messageId: 'a1', headingId: 'check' };
  expect(await page.evaluate(() => window.turnMapPanelTest.puts.at(-1)?.target)).toEqual(ref);
  await page.evaluate(target => {
    const f = window.turnMapPanelTest;
    f.writes[1]!(true);
    f.publish({ bookmarks: [...f.index.bookmarks!, { ...target, note: '初稿', tags: ['重要结论'], createdAt: 1, updatedAt: 2 }] });
  }, ref);
  await view(page, '收藏');
  await page.getByLabel('按收藏标签筛选').selectOption('重要结论');
  await button(page, '编辑收藏 验收清单').click();
  await page.getByLabel('备注', { exact: true }).fill('明天上线');
  const customTag = page.getByLabel('自定义标签', { exact: true });
  await customTag.fill('迭代');
  await customTag.press('Enter');
  await customTag.fill('迭代');
  await button(page, '添加标签').click();
  await button(page, '最终方案').click();
  await button(page, '保存收藏').click();
  expect(await page.evaluate(() => window.turnMapPanelTest.puts.at(-1))).toEqual({
    target: ref, update: { note: '明天上线', tags: ['重要结论', '迭代', '最终方案'] },
  });
  await page.evaluate(() => {
    const f = window.turnMapPanelTest;
    f.writes[2]!(true);
    f.publish({ bookmarks: f.index.bookmarks!.map(b => b.headingId === 'check'
      ? { ...b, note: '明天上线', tags: ['重要结论', '迭代', '最终方案'] } : b) });
  });
  await page.getByLabel('按收藏标签筛选').selectOption('最终方案');
  await expect(page.getByRole('tabpanel')).toContainText('明天上线');
  await button(page, '编辑收藏 验收清单').click();
  await button(page, '移除标签 迭代').click();
  await button(page, '重要结论').click();
  await page.evaluate(() => {
    const f = window.turnMapPanelTest;
    f.publish({ bookmarks: f.index.bookmarks!.map(b => b.headingId === 'check' ? { ...b, note: '另一标签页的备注' } : b) });
  });
  await button(page, '保存收藏').click();
  expect(await page.evaluate(() => window.turnMapPanelTest.puts.at(-1))).toEqual({ target: ref, update: { tags: ['最终方案'] } });
  await page.evaluate(() => {
    const f = window.turnMapPanelTest;
    f.writes[3]!(true);
    f.publish({ bookmarks: f.index.bookmarks!.map(b => b.headingId === 'check' ? { ...b, tags: ['最终方案'] } : b) });
  });
  await expect(page.getByRole('tabpanel')).toContainText('另一标签页的备注');
  await button(page, '定位到 验收清单').click();
  await button(page, '取消收藏 验收清单').click();
  expect(await page.evaluate(() => window.turnMapPanelTest.removes)).toEqual([ref]);
  await page.evaluate(() => {
    const f = window.turnMapPanelTest;
    f.writes[4]!(true);
    f.publish({ bookmarks: f.index.bookmarks!.filter(b => b.headingId !== 'check') });
  });
  await expect(page.getByRole('tabpanel')).toContainText('此标签下尚无收藏');
  await page.getByLabel('按收藏标签筛选').selectOption('');
  await expect(button(page, '定位到 发布方案')).toBeVisible();
  await expect(button(page, '定位到 验收清单')).toHaveCount(1);
  await page.getByLabel('按收藏标签筛选').selectOption('待处理事项');
  await expect(page.getByRole('tabpanel')).toContainText('此标签下尚无收藏');
});

test('shows topic membership, renames the group, and submits a revision-checked order', async ({ page }) => {
  await open(page);
  await view(page, '主题');
  const group = page.getByRole('region', { name: '发布', exact: true });
  await expect(group).toContainText('3 条消息 · 第 1–4 条');
  await expect(button(page, '定位到 如何安排发布？')).toHaveCount(0);
  await button(page, '展开主题 发布').click();
  await expect(group.getByRole('button', { name: '定位到 风险说明' })).toBeVisible();
  await expect(group.getByRole('button', { name: '定位到 有哪些风险？' })).toHaveCount(0);
  await button(page, '修改主题名称 发布').click();
  await page.getByRole('textbox', { name: '主题名称' }).fill('发版');
  await button(page, '保存名称').click();
  expect(await page.evaluate(() => window.turnMapPanelTest.renames)).toEqual([{ id: 'release', title: '发版' }]);
  await expect(group).toBeVisible();
  await page.evaluate(() => {
    const f = window.turnMapPanelTest;
    f.writes[0]!(true);
    f.publish({ topics: f.index.topics!.map(t => t.id === 'release' ? { ...t, title: '发版' } : t) });
  });
  await button(page, '下移 发版').click();
  expect(await page.evaluate(() => window.turnMapPanelTest.moves[0])).toEqual({ ids: ['risks', 'release'], revision: 8 });
  await page.evaluate(() => window.turnMapPanelTest.writes[1]!(false));
  await expect(page.getByRole('status')).toContainText('数据已变更');
  await button(page, '下移 发版').click();
  await page.evaluate(() => {
    const f = window.turnMapPanelTest;
    f.writes[2]!(true); f.publish({ topics: [...f.index.topics!].reverse() });
  });
  await expect(page.getByRole('region').first()).toHaveAccessibleName('风险');
  await expect(button(page, '上移 风险')).toBeDisabled();
});

test('remembers per-conversation scroll and fold state after reopening and reloading the tab', async ({ page }) => {
  await page.evaluate(() => window.mountTurnMapTest('long', 75));
  await open(page);
  await view(page, '目录');
  await button(page, '展开 如何安排发布？').click();
  const scroller = page.getByRole('tabpanel');
  await scroller.evaluate(e => { e.scrollTop = 680; });
  await button(page, '关闭对话导航').click();
  await open(page);
  expect(await scroller.evaluate(e => e.scrollTop)).toBe(680);
  await page.reload();
  await page.addScriptTag({ content: bundle });
  await page.evaluate(() => window.mountTurnMapTest('long', 75));
  await open(page);
  await view(page, '目录');
  expect(await scroller.evaluate(e => e.scrollTop)).toBe(680);
  await expect(button(page, '折叠 如何安排发布？')).toHaveCount(1);
  await page.evaluate(() => window.mountTurnMapTest('another', 75));
  await open(page);
  await view(page, '目录');
  expect(await scroller.evaluate(e => e.scrollTop)).toBe(0);
  await expect(button(page, '展开 如何安排发布？')).toBeVisible();
});

test('keeps v1 message actions functional and cleans subscriptions without removing sibling UI', async ({ page }) => {
  await page.evaluate(() => {
    window.mountTurnMapTest('legacy', 0, true);
    const other = document.createElement('span');
    other.id = 'rail-sibling'; window.turnMapPanelTest.root.append(other);
  });
  await open(page);
  await expect(button(page, '插件设置')).toHaveCount(0);
  await page.getByRole('searchbox', { name: '搜索对话' }).fill('发布');
  await expect(button(page, '导出搜索结果')).toHaveCount(0);
  await expandAnswer(page);
  await expect(button(page, '定位到 实施步骤')).toBeDisabled();
  await expect(button(page, '收藏 实施步骤')).toHaveCount(0);
  await button(page, '收藏 如何安排发布？').click();
  expect(await page.evaluate(() => window.turnMapPanelTest.puts[0]?.target)).toEqual({ conversationId: 'legacy', messageId: 'q1' });
  await page.evaluate(() => {
    const f = window.turnMapPanelTest; f.lifetime.abort(); f.writes[0]!(true);
  });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('#rail-sibling')).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => window.turnMapPanelTest.indices.readers)).toBe(0);
});

test.describe('compatibility with the rail module', () => {
  const railEntry = resolve(process.env.TURNMAP_QA_RAIL_ROOT ?? '.', 'src/content/ui/rail/index.ts');
  test.skip(!existsSync(railEntry), 'Use the integrated rail or set TURNMAP_QA_RAIL_ROOT to its Worktree.');

  test('uses the same observed reading position and dark palette as C in one Shadow Root', async ({ page }) => {
    const built = await build({ entryPoints: [railEntry], bundle: true, write: false, format: 'iife', globalName: 'TurnMapRailQA' });
    await page.addScriptTag({ content: built.outputFiles[0]!.text });
    await page.setViewportSize({ width: 320, height: 568 });
    await page.evaluate(() => {
      window.mountTurnMapTest('paired', 75);
      document.documentElement.classList.add('dark');
      const f = window.turnMapPanelTest;
      window.turnMapRailTestLifetime = new AbortController();
      window.TurnMapRailQA.mountRail(f.root, f.index.conversationId, f.services, window.turnMapRailTestLifetime.signal);
    });
    const rail = page.getByRole('listbox', { name: '提问导航' });
    await expect(rail).toBeVisible();
    const tickWindow = (await rail.boundingBox())!;
    const launcher = (await button(page, '打开对话导航').boundingBox())!;
    expect(launcher.y).toBeGreaterThanOrEqual(tickWindow.y + tickWindow.height);
    const colors = await page.evaluate(() => ['.tm-panel-layer', '.tm-rail-layer'].map(selector => {
      const style = getComputedStyle(window.turnMapPanelTest.root.querySelector(selector)!);
      return [style.colorScheme, style.color];
    }));
    expect(colors[0]).toEqual(colors[1]);
    expect(colors[0]?.[0]).toBe('dark');
    await open(page);
    await view(page, '目录');
    await page.evaluate(() => window.turnMapPanelTest.reading.publish({ ok: true,
      value: { conversationId: 'paired', messageId: 'a1', headingId: 'check' } }));
    await expect(page.getByRole('tabpanel').locator('[aria-current="location"]')).toContainText('验收清单');
    await expect(rail.getByRole('option', { name: /如何安排发布/ })).toHaveAttribute('aria-current', 'location');
    await page.evaluate(() => window.turnMapPanelTest.lifetime.abort());
    await expect(rail).toBeVisible();
    await page.evaluate(() => {
      const f = window.turnMapPanelTest;
      f.reading.publish({ ok: true, value: { conversationId: 'paired', messageId: 'q2' } });
    });
    await expect(rail.getByRole('option', { name: /有哪些风险/ })).toHaveAttribute('aria-current', 'location');
    await page.evaluate(() => window.turnMapRailTestLifetime.abort());
  });
});
