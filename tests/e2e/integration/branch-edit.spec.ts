import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../../support/extension';
import { branchPage, rounds, type Turn } from './branch-page';

async function expectQuestions(rail: Locator, turns: readonly Turn[]) {
  await expect.poll(() => rail.getByRole('option').evaluateAll(rows => rows.map(row => row.getAttribute('aria-label'))))
    .toEqual(turns.map((turn, i) => '提问 ' + (i + 1) + '，' + turn.question));
}

async function panelTab(page: Page, name: string) {
  const open = page.getByRole('button', { name: '打开对话导航' });
  const tab = page.getByRole('tab', { name, exact: true });
  if (!await tab.isVisible()) await open.click();
  await tab.click();
  return page.getByRole('tabpanel');
}

test('editing earlier turns repeatedly replaces the rail, index and search and restores each selected branch', async ({ page }) => {
  const original = rounds('原', 6);
  const chat = await branchPage(page, original);
  await expectQuestions(chat.rail, original);
  const toc = await panelTab(page, '目录');
  await toc.getByRole('button', { name: '收藏 原提问6', exact: true }).click();
  await expect(toc.getByRole('button', { name: '取消收藏 原提问6', exact: true })).toBeVisible();

  let edited = [...original.slice(0, 2), ...rounds('改', 1)];
  // The server still returns the old branch when the edit first appears on screen.
  await chat.edit(original[2]!.key, edited);
  await expectQuestions(chat.rail, edited);
  const newToc = await panelTab(page, '目录');
  await expect(newToc.getByRole('button', { name: '定位到 改提问1', exact: true })).toBeVisible();
  await expect(newToc.getByRole('button', { name: '定位到 原提问6', exact: true })).toHaveCount(0);
  for (const next of rounds('续', 3)) {
    edited = [...edited, next];
    await chat.send(edited);
    await expectQuestions(chat.rail, edited);
  }
  const search = await panelTab(page, '搜索');
  const input = page.getByRole('searchbox', { name: '搜索对话' });
  await input.fill('续回答3');
  await expect(search.getByRole('button', { name: /定位到搜索结果/ })).toContainText('续回答3');
  await input.fill('原回答6');
  await expect(search).toContainText('已收录的消息中没有匹配结果。');
  const saved = await panelTab(page, '收藏');
  await expect(saved.getByRole('button', { name: '定位到 原提问6', exact: true })).toHaveCount(0);

  chat.server(original);
  await chat.version(edited[2]!.key, 'Previous', original);
  await expectQuestions(chat.rail, original);
  await expect((await panelTab(page, '收藏')).getByRole('button', { name: '定位到 原提问6', exact: true })).toBeVisible();
  chat.server(edited);
  await chat.version(original[2]!.key, 'Next', edited);
  await expectQuestions(chat.rail, edited);
  const rootEdit = rounds('首', 1);
  await chat.edit(original[0]!.key, rootEdit);
  await expectQuestions(chat.rail, rootEdit);
  const last = [...rootEdit, ...rounds('再', 2)];
  await chat.send(last);
  await expectQuestions(chat.rail, last);
  await chat.reopen(last);
  await expectQuestions(chat.rail, last);
  await expect((await panelTab(page, '目录')).getByRole('button', { name: '定位到 再提问2', exact: true })).toBeVisible();
  await expect(page).toHaveURL(chat.address);
});

test('a historical edit in a virtualized conversation survives a delayed older page and new rounds', async ({ page }) => {
  const original = rounds('历史', 42);
  const chat = await branchPage(page, original, 39, false);
  await expectQuestions(chat.rail, original.slice(-15));
  let release!: () => void;
  chat.gate(new Promise<void>(r => { release = r; }));
  const pending = page.waitForRequest(r => r.url().includes(chat.id + '/messages?'));
  await page.getByRole('button', { name: '加载更早 15 轮' }).click();
  await pending;
  try {
    await chat.window(16, 20);
    await expect(chat.article(original[17]!.key)).toBeVisible();
    // A remounted window alone leaves the recent directory intact.
    await expectQuestions(chat.rail, original.slice(-15));
    const fork = [...original.slice(0, 17), ...rounds('历史改', 1)];
    chat.server(fork);
    await chat.edit(original[17]!.key, fork, 16);
    await expect(chat.rail.getByRole('option', { name: /历史改提问1$/ })).toBeVisible();
    await expect(chat.rail.getByRole('option', { name: /历史提问42$/ })).toHaveCount(0);
    release();
    const continued = [...fork, ...rounds('历史续', 2)];
    chat.server(continued);
    await chat.send(continued, 16);
    await expect(chat.rail.getByRole('option', { name: /历史续提问2$/ })).toBeVisible();
    await expect((await panelTab(page, '目录')).getByRole('button', { name: '定位到 历史续提问2', exact: true })).toBeVisible();
    await expect(chat.rail.getByRole('option', { name: /历史提问42$/ })).toHaveCount(0);
  } finally { release(); }
});

test('reopening an already indexed conversation on another branch repairs search and later capture', async ({ page }) => {
  const original = rounds('归档', 7);
  const chat = await branchPage(page, original);
  await expect((await panelTab(page, '目录')).getByRole('button', { name: '定位到 归档提问7', exact: true })).toBeVisible();
  const reopened = [...original.slice(0, 2), ...rounds('重开', 5)];
  // The switch happened outside this content-script lifetime; only the tail is mounted.
  await chat.reopen(reopened, 5);
  await expectQuestions(chat.rail, reopened);
  await expect((await panelTab(page, '目录')).getByRole('button', { name: '定位到 重开提问5', exact: true })).toBeVisible();
  const search = await panelTab(page, '搜索');
  await page.getByRole('searchbox', { name: '搜索对话' }).fill('归档回答7');
  await expect(search).toContainText('已收录的消息中没有匹配结果。');
  const next = [...reopened, ...rounds('重开后', 1)];
  await chat.send(next, 5);
  await expectQuestions(chat.rail, next);
  await expect((await panelTab(page, '目录')).getByRole('button', { name: '定位到 重开后提问1', exact: true })).toBeVisible();
});

test('repairs an older index containing both versions without requiring the user to clear bookmarks', async ({ page }) => {
  const common = rounds('共用', 3), old = rounds('失效', 3), active = rounds('保留', 4);
  const chat = await branchPage(page, [...common, ...old, ...active]);
  const toc = await panelTab(page, '目录');
  for (const turn of [old[0]!, active[0]!]) {
    await toc.getByRole('button', { name: '收藏 ' + turn.question, exact: true }).click();
    await expect(toc.getByRole('button', { name: '取消收藏 ' + turn.question, exact: true })).toBeVisible();
  }
  const selected = [...common, ...active];
  await chat.reopen(selected, 4);
  await expectQuestions(chat.rail, selected);
  const saved = await panelTab(page, '收藏');
  await expect(saved.getByRole('button', { name: '定位到 保留提问1', exact: true })).toBeVisible();
  await expect(saved.getByRole('button', { name: '定位到 失效提问1', exact: true })).toHaveCount(0);
  const search = await panelTab(page, '搜索');
  await page.getByRole('searchbox', { name: '搜索对话' }).fill('失效回答');
  await expect(search).toContainText('已收录的消息中没有匹配结果。');
  const returned = [...common, ...old];
  await chat.reopen(returned);
  await expectQuestions(chat.rail, returned);
  await expect((await panelTab(page, '收藏')).getByRole('button', { name: '定位到 失效提问1', exact: true })).toBeVisible();
});

test('verifies a paginated active branch when a reopened historical window does not contain its fork point', async ({ page }) => {
  const common = rounds('旧起点', 8), old = [...common, ...rounds('旧路径', 24)];
  const selected = [...common, ...rounds('现路径', 23)];
  const chat = await branchPage(page, old, 29);
  await expect((await panelTab(page, '目录')).getByRole('button', { name: '定位到 ' + old.at(-1)!.question, exact: true })).toBeVisible();
  const previousPage = page.waitForRequest(r => r.url().includes(chat.id + '/messages?'));
  await chat.reopen(selected, 28);
  await previousPage;
  await expectQuestions(chat.rail, selected.slice(-15));
  await expect((await panelTab(page, '目录')).getByRole('button', { name: '定位到 ' + selected.at(-1)!.question, exact: true })).toBeVisible();
  const extended = [...selected, ...rounds('验后', 1)];
  await chat.send(extended, 28);
  await expect(chat.rail.getByRole('option', { name: /验后提问1$/ })).toBeVisible();
  await expect((await panelTab(page, '目录')).getByRole('button', { name: '定位到 验后提问1', exact: true })).toBeVisible();
});

test('changing an answer version keeps the prompt, drops its old descendants and indexes the streaming alternative', async ({ page }) => {
  const original = rounds('版本', 5);
  const chat = await branchPage(page, original);
  await expect((await panelTab(page, '目录')).getByRole('button', { name: '定位到 版本提问5', exact: true })).toBeVisible();
  const question = original[2]!;
  const variant = [...original.slice(0, 2), { ...question, answerKey: 'alternative-a3', answer: '新答案的开头' }];
  await chat.version(question.key + '-a', 'Next', variant);
  await expectQuestions(chat.rail, variant);
  await chat.stream('alternative-a3', '新答案的开头，流式补写已结束');
  const search = await panelTab(page, '搜索');
  await page.getByRole('searchbox', { name: '搜索对话' }).fill('流式补写已结束');
  await expect(search.getByRole('button', { name: /定位到搜索结果/ })).toContainText('流式补写已结束');
  const followup = { ...rounds('同名', 1)[0]!, question: question.question };
  const next = [...variant, followup];
  await chat.send(next);
  await expectQuestions(chat.rail, next);
  await chat.rail.getByRole('option').last().click();
  await expect(chat.article(followup.key)).toBeInViewport();
  await chat.version('alternative-a3', 'Previous', original);
  await expectQuestions(chat.rail, original);
});

test('verifies a previously unseen version after the whole virtual window is replaced and the account head initially lags', async ({ page }) => {
  const common = rounds('前缀', 7), old = [...common, ...rounds('当前版', 3)];
  const alternate = [...common, ...rounds('未见版', 3)];
  const chat = await branchPage(page, old, 6, false);
  await expectQuestions(chat.rail, old);
  await expect((await panelTab(page, '目录')).getByRole('button', { name: '定位到 当前版提问3', exact: true })).toBeVisible();
  const read = page.waitForRequest(r => r.url().includes('/backend-api/conversations/' + chat.id + '?'), { timeout: 6000 });
  await chat.version(old[7]!.key, 'Previous', alternate, 7);
  await read;
  // No old node remains mounted, and all three new prompts are potential candidates.
  await expect(chat.article(old[7]!.key)).toHaveCount(0);
  await expect(chat.article(alternate[9]!.key)).toBeVisible();
  chat.server(alternate);
  await expectQuestions(chat.rail, alternate);
  const toc = await panelTab(page, '目录');
  await expect(toc.getByRole('button', { name: '定位到 未见版提问3', exact: true })).toBeVisible();
  await expect(toc.getByRole('button', { name: '定位到 当前版提问3', exact: true })).toHaveCount(0);
  const continued = [...alternate, ...rounds('首切续', 1)];
  await chat.send(continued, 7);
  await expectQuestions(chat.rail, continued);
});
