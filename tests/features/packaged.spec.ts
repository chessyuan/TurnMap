import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import type { Page } from '@playwright/test';
import { expect, test } from '../support/extension';
import { articles, button, conversationId, heading, openConversation, openHeadings, question, tab } from '../e2e/integration/conversation';

async function openTools(chat: Page, action = '插件设置') {
  const next = chat.context().waitForEvent('page');
  await button(chat, action).click();
  const options = await next;
  await options.waitForURL(/chrome-extension:\/\/[^/]+\/options\.html/u);
  return options;
}
const section = (page: Page, name: string) => page.getByRole('link', { name, exact: true }).click();
const field = (page: Page, name: string) => page.getByLabel(name, { exact: true });

async function resetSettings(page: Page) {
  await section(page, '数据管理');
  await button(page, '重置设置').click();
  await button(page, '确认重置设置').click();
  await expect(page.getByText('已完成重置设置。', { exact: true })).toBeVisible();
  await section(page, '设置');
  await expect(field(page, '侧边位置')).toHaveValue('right');
}

async function download(page: Page) {
  const event = page.waitForEvent('download');
  await button(page, '下载文件').click();
  const file = await event;
  const path = await file.path();
  if (!path) throw new Error('Chromium did not provide a downloaded file.');
  return { name: file.suggestedFilename(), text: await readFile(path, 'utf8') };
}

test('options replace the two rail buttons and control the open conversation live', async ({ page }, info) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await openConversation(page, conversationId());
  const options = await openTools(page);
  try {
    await expect(page.getByRole('button', { name: /^(移到左侧|移到右侧|隐藏轨道|显示轨道)$/ })).toHaveCount(0);
    await field(options, '侧边位置').selectOption('left');
    await expect(page.locator('.tm-rail-layer')).toHaveAttribute('data-side', 'left');
    await expect.poll(async () => (await page.getByRole('dialog').boundingBox())?.x ?? Infinity).toBeLessThan(100);
    await field(options, '主题').selectOption('dark');
    await expect.poll(() => page.locator('.tm-panel-layer').evaluate(el => getComputedStyle(el).colorScheme)).toBe('dark');
    await field(options, '刻度密度').selectOption('compact');
    await expect(page.locator('.tm-rail-layer')).toHaveAttribute('data-density', 'compact');
    await field(options, '显示轨道').uncheck();
    await expect(page.getByRole('listbox', { name: '提问导航' })).toHaveCount(0);
    await field(options, '显示轨道').check();
    await field(options, '显示消息').selectOption('assistant');
    await expect(page.getByRole('listbox', { name: 'AI 回答导航' })).toBeVisible();
    await tab(page, '目录').click();
    await expect(button(page, '定位到 ' + question)).toHaveCount(0);
    await expect(page.getByRole('tabpanel').getByRole('button', { name: /^定位到 发布计划/ })).toBeVisible();
    await field(options, '显示预览卡片').uncheck();
    await field(options, '显示悬浮搜索按钮').uncheck();
    await field(options, '打开对话搜索').fill('Ctrl+Alt+J');
    await button(options, '保存快捷键').click();
    await expect(options.getByText('设置已保存。', { exact: true })).toBeVisible();
    await options.reload();
    await expect(field(options, '打开对话搜索')).toHaveValue('Ctrl+Alt+J');
    await expect(field(options, '显示预览卡片')).not.toBeChecked();
    await expect(field(options, '显示悬浮搜索按钮')).not.toBeChecked();
    await button(page, '关闭对话导航').click();
    await expect(button(page, '打开对话导航')).toHaveCount(0);
    await page.evaluate(() => {
      const input = document.createElement('textarea');
      input.id = 'qa-chat-input';
      document.body.append(input);
      input.focus();
    });
    await page.keyboard.press('Control+Alt+J');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.locator('#qa-chat-input').evaluate(node => node.remove());
    await page.keyboard.press('Alt+Shift+F');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.keyboard.press('Control+Alt+J');
    await expect(page.getByRole('searchbox', { name: '搜索对话' })).toBeFocused();

    await resetSettings(options);
    await button(page, '关闭对话导航').click();
    await expect(button(page, '打开对话导航')).toBeVisible();
    for (const [width, height] of [[1280, 880], [360, 740]] as const) {
      await options.setViewportSize({ width, height });
      expect(await options.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await options.screenshot({ path: info.outputPath('settings-' + width + '.png'), fullPage: true });
    }
  } finally {
    await resetSettings(options);
    await options.close();
  }
});

test('Chrome opens its registered options page without a conversation or an arbitrary cleanup target', async ({ context }) => {
  const worker = context.serviceWorkers().find(item => item.url().endsWith('/background.js'))!;
  const url = new URL('options.html', worker.url()).href;
  await worker.evaluate(() => chrome.runtime.openOptionsPage());
  const opened = () => context.pages().find(page => page.url().split('#')[0] === url);
  await expect.poll(() => Boolean(opened())).toBe(true);
  const options = opened()!;
  try {
    await expect(field(options, '显示轨道')).toBeEnabled();
    await section(options, '数据管理');
    await expect(field(options, '目标对话')).toHaveValue('');
    await expect(button(options, '清理当前对话索引')).toBeDisabled();
  } finally { await options.close(); }
});

test('downloads search, bookmark, topic and conversation exports through the packaged options page', async ({ page, context }) => {
  const id = conversationId();
  await openConversation(page, id, articles.replace(/aria-posinset="\d+"/gu, ''));
  await openHeadings(page);
  await button(page, '收藏 ' + question).click();
  await expect(button(page, '取消收藏 ' + question)).toBeVisible();
  await button(page, '收藏 ' + heading).last().click();
  await expect(button(page, '取消收藏 ' + heading)).toHaveCount(1);
  const worker = context.serviceWorkers().find(w => w.url().endsWith('/background.js'))!;
  const seed = await build({ entryPoints: ['tests/e2e/integration/topics-fixture.ts'], bundle: true,
    write: false, format: 'iife', globalName: 'TurnMapExportQA' });
  await worker.evaluate(seed.outputFiles[0]!.text + '\nTurnMapExportQA.seedTopics(' + JSON.stringify(id) + ');');
  await tab(page, '搜索').click();
  await field(page, '搜索对话').fill('回滚阈值');
  await field(page, '筛选角色').selectOption('assistant');
  await expect(button(page, '定位到搜索结果 AI · 第 2 条')).toBeVisible();
  const options = await openTools(page, '导出搜索结果');
  try {
    await expect(field(options, '导出会话')).toHaveValue(id);
    await expect(field(options, '搜索关键词')).toHaveValue('回滚阈值');
    await expect(field(options, '搜索角色')).toHaveValue('assistant');
    await field(options, '文件格式').selectOption('json');
    const search = JSON.parse((await download(options)).text);
    expect(search.scope).toEqual({ kind: 'search', text: '回滚阈值', role: 'assistant' });
    expect(search.coverage.historyStartReached).toBe(false);
    expect(search.entries).toHaveLength(1);
    expect(search.entries[0].hit.excerpt).toContain('回滚阈值');
    await field(options, '导出范围').selectOption('bookmarks');
    await field(options, '文件格式').selectOption('markdown');
    const bookmark = await download(options);
    expect(bookmark.name).toMatch(/\.md$/u);
    expect(bookmark.text).toContain(question);
    expect(bookmark.text).toContain('逐项核对');
    expect(bookmark.text).not.toContain('回滚阈值');
    expect(bookmark.text).toContain('数据完整性');
    await field(options, '导出范围').selectOption('topics');
    await field(options, '导出主题').selectOption('release');
    await field(options, '文件格式').selectOption('html');
    const topic = await download(options);
    expect(topic.name).toMatch(/\.html$/u);
    expect(topic.text).toContain('主题 · 发布');
    expect(topic.text).toContain('数据完整性');
    await field(options, '导出范围').selectOption('indexed');
    await field(options, '文件格式').selectOption('json');
    const conversation = JSON.parse((await download(options)).text);
    expect(conversation.entries.map((entry: { ordinal: number }) => entry.ordinal)).toEqual([1, 2, 3]);
    expect(conversation.coverage.indexedCount).toBe(3);
  } finally { await options.close(); }
});

test('MyPrompts survives scoped and global index maintenance and supports actual clipboard copy', async ({ page, context }) => {
  const id = conversationId();
  const otherId = conversationId();
  const other = await context.newPage();
  await openConversation(other, otherId);
  await tab(other, '目录').click();
  await expect(button(other, '定位到 ' + question)).toBeVisible();
  await openConversation(page, id);
  await tab(page, '目录').click();
  await button(page, '收藏 ' + question).click();
  await expect(button(page, '取消收藏 ' + question)).toBeVisible();
  const options = await openTools(page);
  const title = '发布复核 ' + id.slice(-8);
  const body = '检查关键指标并确认负责人。';
  try {
    await section(options, 'MyPrompts');
    await button(options, '新建提示词').click();
    await field(options, '标题').fill(title);
    await field(options, '正文').fill(body);
    await field(options, '分类').fill('运维');
    await button(options, '保存提示词').click();
    const card = options.getByRole('article', { name: title, exact: true });
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: '编辑', exact: true }).click();
    await field(options, '分类').fill('发布');
    await button(options, '保存提示词').click();
    await expect(card.locator('.category')).toHaveText('发布');
    await options.reload();
    await section(options, 'MyPrompts');
    await field(options, '筛选分类').selectOption('named/发布');
    await field(options, '搜索提示词').fill('关键指标');
    await expect(card).toBeVisible();
    await options.bringToFront();
    await card.getByRole('button', { name: '复制', exact: true }).click();
    await expect(options.getByText('已复制提示词正文。', { exact: true })).toBeVisible();
    const filter = field(options, '搜索提示词');
    await filter.fill('');
    await filter.press('Control+V');
    await expect(filter).toHaveValue(body);

    await section(options, '数据管理');
    await field(options, '目标对话').selectOption(id);
    await button(options, '清理当前对话索引').click();
    await button(options, '取消').click();
    await expect(button(page, '定位到 ' + question)).toBeVisible();
    await button(options, '清理当前对话索引').click();
    await button(options, '确认清理当前对话索引').click();
    await expect(page.getByRole('tabpanel')).toContainText('尚无已收录的消息');
    await expect(button(other, '定位到 ' + question)).toBeVisible();
    await tab(page, '收藏').click();
    await expect(button(page, '取消收藏 已收藏的消息')).toBeVisible();
    // All writes here are confined to the project's isolated, offline QA profile.
    await button(options, '清理全部索引').click();
    await button(options, '确认清理全部索引').click();
    await expect(other.getByRole('tabpanel')).toContainText('尚无已收录的消息');
    await expect(button(page, '取消收藏 已收藏的消息')).toBeVisible();
    await button(options, '清理全部收藏').click();
    await button(options, '确认清理全部收藏').click();
    await expect(button(page, '取消收藏 已收藏的消息')).toHaveCount(0);
    await section(options, 'MyPrompts');
    await expect(card).toContainText(body);
    await card.getByRole('button', { name: '删除', exact: true }).click();
    await card.getByRole('button', { name: '确认删除', exact: true }).click();
    await expect(card).toHaveCount(0);
  } finally {
    await options.close();
    await other.close();
  }
});
