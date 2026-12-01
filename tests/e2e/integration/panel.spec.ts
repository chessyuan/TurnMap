import { build } from 'esbuild';
import type { Page } from '@playwright/test';
import { expect, test } from '../../support/extension';
import { articles, button, conversationId, firstArticle, heading, laterArticles, openConversation, question, secondQuestion, tab, url } from './conversation';

async function openHeadings(page: Page) {
  await page.locator('#feed').evaluate(el => { el.scrollTop = 0; });
  await tab(page, '目录').click();
  const body = page.getByRole('tabpanel');
  const questionToggle = body.getByRole('button', { name: '展开 ' + question, exact: true });
  await expect(button(page, '定位到 ' + question)).toHaveAttribute('aria-current', 'location');
  if (await questionToggle.count()) await questionToggle.click();
  await expect(body.getByRole('button', { name: /^定位到 发布计划/ })).toBeVisible();
  const answerToggle = body.getByRole('button', { name: /^展开 发布计划/ });
  if (await answerToggle.count()) await answerToggle.click();
  await expect(button(page, '定位到 ' + heading).first()).toBeVisible();
  const h2Toggle = button(page, '展开 ' + heading);
  if (await h2Toggle.count()) await h2Toggle.click();
  const jumps = button(page, '定位到 ' + heading);
  await expect(jumps).toHaveCount(2);
  return jumps;
}

async function visibleHeading(page: Page, selector: 'h2' | 'h3') {
  return page.locator('#feed ' + selector).evaluate(el => {
    const r = el.getBoundingClientRect();
    const view = el.closest('#feed')!.getBoundingClientRect();
    return r.top >= view.top && r.bottom <= view.bottom;
  });
}

test('packaged panel searches captured DOM, jumps to duplicate titles and follows the reading viewport', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openConversation(page, conversationId());
  await expect(tab(page, '搜索')).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('searchbox', { name: '搜索对话' }).fill('回滚阈值');
  await page.getByLabel('筛选角色').selectOption('assistant');
  const result = button(page, '定位到搜索结果 AI · 第 2 条');
  await expect(result).toContainText('约定回滚阈值');
  await expect(result.locator('mark')).toHaveText('回滚阈值');
  await result.click();
  await expect.poll(() => page.locator('#feed').evaluate(el => el.scrollTop)).toBeGreaterThan(0);

  const jumps = await openHeadings(page);
  await jumps.last().click();
  await expect.poll(() => visibleHeading(page, 'h3')).toBe(true);
  expect(await visibleHeading(page, 'h2')).toBe(false);
  await jumps.first().click();
  await expect.poll(() => visibleHeading(page, 'h2')).toBe(true);
  expect(await visibleHeading(page, 'h3')).toBe(false);

  // Scroll the chat independently from both navigation surfaces.
  for (const [index, selector] of ['h2', 'h3'].entries()) {
    await page.locator('#feed ' + selector).evaluate(el => el.scrollIntoView({ block: 'start' }));
    await expect(jumps.nth(index)).toHaveAttribute('aria-current', 'location');
    await expect(page.getByRole('option', { name: '提问 1，' + question })).toHaveAttribute('aria-current', 'location');
  }
  const webStores = await page.evaluate(() => indexedDB.databases());
  expect(webStores.map(store => store.name)).not.toContain('turnmap');
});

test('packaged heading and message bookmarks survive refresh with independent notes and tags', async ({ page }) => {
  await openConversation(page, conversationId());
  await openHeadings(page);
  await button(page, '收藏 ' + question).click();
  await expect(button(page, '取消收藏 ' + question)).toHaveAttribute('aria-pressed', 'true');
  const star = button(page, '收藏 ' + heading);
  await star.first().click();
  await expect(star).toHaveCount(1);
  await star.click();
  await expect(button(page, '取消收藏 ' + heading)).toHaveCount(2);

  await tab(page, '收藏').click();
  await button(page, '编辑收藏 ' + heading).first().click();
  await page.getByLabel('备注', { exact: true }).fill('先由值班同事复核');
  await button(page, '最终方案').click();
  await page.getByLabel('自定义标签', { exact: true }).fill('已审');
  await button(page, '保存收藏').click();
  await expect(page.getByRole('tabpanel')).toContainText('先由值班同事复核');
  await page.reload();
  await button(page, '打开对话导航').click();
  await tab(page, '收藏').click();
  const filter = page.getByLabel('按收藏标签筛选');
  await expect(button(page, '定位到 ' + heading)).toHaveCount(2);
  await expect(button(page, '定位到 ' + question)).toBeVisible();
  await filter.selectOption('已审');
  await expect(button(page, '定位到 ' + heading)).toHaveCount(1);
  await expect(page.getByRole('tabpanel')).toContainText('先由值班同事复核');
  await filter.selectOption('最终方案');
  await button(page, '取消收藏 ' + heading).click();
  await expect(page.getByRole('tabpanel')).toContainText('此标签下尚无收藏');
  await filter.selectOption('');
  await expect(button(page, '定位到 ' + heading)).toHaveCount(1);
  await expect(button(page, '定位到 ' + question)).toBeVisible();
});

test('packaged topics reflect committed memberships, name and order after reopening', async ({ page, context }) => {
  const id = conversationId();
  await openConversation(page, id);
  await tab(page, '目录').click();
  await expect(button(page, '定位到 ' + secondQuestion)).toBeVisible();
  await tab(page, '主题').click();
  const worker = context.serviceWorkers().find(w => w.url().endsWith('/background.js'));
  if (!worker) throw new Error('The packaged extension service worker is missing.');
  const bundle = await build({ entryPoints: ['tests/e2e/integration/topics-fixture.ts'],
    bundle: true, write: false, format: 'iife', globalName: 'TurnMapTestTopics' });
  await worker.evaluate(bundle.outputFiles[0]!.text + '\nTurnMapTestTopics.seedTopics(' + JSON.stringify(id) + ');');
  const group = (name: string) => page.getByRole('region', { name, exact: true });
  await expect(group('发布')).toContainText('2 条消息 · 第 1–2 条');
  await expect(group('复核')).toContainText('1 条消息 · 第 2 条');
  await button(page, '展开主题 发布').click();
  await expect(group('发布').getByRole('button', { name: '定位到 ' + question })).toBeVisible();
  await button(page, '修改主题名称 发布').click();
  await page.getByRole('textbox', { name: '主题名称' }).fill('最终发布');
  await button(page, '保存名称').click();
  const regions = page.getByRole('tabpanel').getByRole('region');
  await expect(group('最终发布')).toBeVisible();
  // Move relative to the committed order, independent of the store's initial sort.
  const first = await regions.first().getAttribute('aria-label');
  await button(page, (first === '最终发布' ? '下移 ' : '上移 ') + '最终发布').click();
  const expected = first === '最终发布' ? ['复核', '最终发布'] : ['最终发布', '复核'];
  await expect(regions.first()).toHaveAccessibleName(expected[0]!);
  await page.reload();
  await button(page, '打开对话导航').click();
  await tab(page, '主题').click();
  await expect(regions.first()).toHaveAccessibleName(expected[0]!);
  await expect(regions.last()).toHaveAccessibleName(expected[1]!);
  await expect(group('最终发布')).toContainText('2 条消息 · 第 1–2 条');
});

test('same-document navigation remounts both surfaces and isolates the old conversation', async ({ page }) => {
  const first = conversationId(), second = conversationId();
  await openConversation(page, first);
  await tab(page, '目录').click();
  await expect(button(page, '定位到 ' + question)).toBeVisible();
  await button(page, '收藏 ' + question).click();
  await expect(button(page, '取消收藏 ' + question)).toBeVisible();

  await page.evaluate(({ secondUrl, markup }) => {
    history.pushState({}, '', secondUrl);
    document.querySelector('#feed')!.innerHTML = markup;
  }, { secondUrl: url(second), markup: articles.replace(question, '第二次讨论的问题') });
  await button(page, '打开对话导航').click();
  await tab(page, '目录').click();
  await expect(button(page, '定位到 第二次讨论的问题')).toBeVisible();
  await expect(button(page, '定位到 ' + question)).toHaveCount(0);
  await tab(page, '收藏').click();
  await expect(button(page, '定位到 ' + question)).toHaveCount(0);

  await page.evaluate(({ firstUrl, markup }) => {
    history.pushState({}, '', firstUrl);
    document.querySelector('#feed')!.innerHTML = markup;
  }, { firstUrl: url(first), markup: articles });
  await button(page, '打开对话导航').click();
  await tab(page, '收藏').click();
  await expect(button(page, '定位到 ' + question)).toBeVisible();
  await expect(page.locator('turnmap-extension-root')).toHaveCount(1);
});

test('history completion scrolls the site, commits the earlier message and makes it searchable', async ({ page }) => {
  await openConversation(page, conversationId(), laterArticles);
  const load = button(page, '补全历史');
  await expect(load).toBeVisible();
  await expect(page.getByText('已收录 2 条', { exact: false })).toBeVisible();
  await page.locator('#feed').evaluate((feed, earlier) => {
    feed.scrollTop = feed.scrollHeight;
    feed.addEventListener('scroll', () => {
      if (feed.scrollTop === 0 && !feed.querySelector('[data-message-id="q1"]')) {
        feed.insertAdjacentHTML('afterbegin', earlier);
      }
    });
  }, firstArticle);
  await load.click();
  await expect(page.locator('#feed [data-message-id="q1"]')).toHaveText(question);
  await expect(load).toHaveCount(0);
  await page.getByRole('searchbox', { name: '搜索对话' }).fill('怎样验证');
  await expect(button(page, '定位到搜索结果 用户 · 第 1 条')).toContainText(question);
});

test('the open drawer can keep writing and follow the index after its extension worker restarts', async ({ page, context }) => {
  await openConversation(page, conversationId());
  await tab(page, '目录').click();
  await button(page, '收藏 ' + question).click();
  await expect(button(page, '取消收藏 ' + question)).toBeVisible();
  const worker = context.serviceWorkers().find(w => w.url().endsWith('/background.js'));
  if (!worker) throw new Error('The packaged worker is missing before suspension.');
  const lifetimeMarker = 'qa-worker-' + conversationId();
  await worker.evaluate(key => { Reflect.set(globalThis, key, true); }, lifetimeMarker);
  const devtools = await context.newCDPSession(page);
  try {
    const workers = async () => (await devtools.send('Target.getTargets')).targetInfos
      .filter(target => target.type === 'service_worker' && target.url === worker.url());
    const previous = (await workers())[0];
    if (!previous) throw new Error('The packaged worker is missing before suspension.');
    await devtools.send('Target.closeTarget', { targetId: previous.targetId });
    await expect.poll(async () => (await workers()).some(w => w.targetId === previous.targetId)).toBe(false);

    await tab(page, '搜索').click();
    await page.getByRole('searchbox', { name: '搜索对话' }).fill('回滚阈值');
    await expect(button(page, '定位到搜索结果 AI · 第 2 条')).toBeVisible();
    await tab(page, '目录').click();
    await button(page, '收藏 ' + secondQuestion).click();
    await expect(button(page, '取消收藏 ' + secondQuestion)).toBeVisible();
    await tab(page, '收藏').click();
    await expect(button(page, '定位到 ' + question)).toBeVisible();
    await expect(button(page, '定位到 ' + secondQuestion)).toBeVisible();
    const resumed = context.serviceWorkers().find(w => w.url() === worker.url());
    if (!resumed) throw new Error('The extension worker did not wake.');
    expect(await resumed.evaluate(key => Reflect.has(globalThis, key), lifetimeMarker)).toBe(false);
  } finally {
    await devtools.detach();
  }
});
