import type { Page, Worker } from '@playwright/test';
import { expect, test } from '../../support/extension';
import { branchPage, rounds } from './branch-page';
import { conversationId, url } from './conversation';

// Keep an actual write transaction open while the content script observes new messages.
async function holdIndexWrites(worker: Worker) {
  return worker.evaluateHandle(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('turnmap');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    let held = true;
    const tx = db.transaction('conversations', 'readwrite');
    tx.oncomplete = tx.onabort = () => db.close();
    await new Promise<void>((ready, reject) => {
      const store = tx.objectStore('conversations');
      function read() {
        const request = store.count();
        request.onerror = () => reject(request.error);
        request.onsuccess = () => { ready(); if (held) read(); };
      }
      read();
    });
    return () => { held = false; };
  });
}

async function awaitPaint(page: Page) {
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

test('shows each submitted prompt before the answer, even when the prior answer has different public IDs in history and on screen', async ({ page }) => {
  const first = rounds('第一轮', 1)[0]!;
  const serverMessage = (id: string, role: string, text: string) => ({ id, author: { role }, content: { content_type: 'text', parts: [text] } });
  const chat = await branchPage(page, [first], 0, false, id => ({
    conversation_id: id, current_node: 'server-answer', page_info: { has_previous_page: false, start_cursor: null },
    messages: [serverMessage(first.key, 'user', first.question), serverMessage('progress', 'assistant', '正在查找'),
      serverMessage('server-answer', 'assistant', first.answer)],
  }));
  await expect(chat.rail.getByRole('option')).toHaveCount(1);
  const input = page.getByRole('textbox', { name: '新提问' });
  await input.fill('还没发出的草稿');
  await awaitPaint(page);
  await expect(chat.rail.getByRole('option')).toHaveCount(1);
  await expect(chat.rail.getByRole('option', { name: /还没发出的草稿/ })).toHaveCount(0);
  const [second, third] = rounds('追问', 2);
  const posted = { ...second!, answer: '' };
  await chat.send([first, posted]);
  const newTick = chat.rail.getByRole('option', { name: '提问 2，' + posted.question, exact: true });
  await expect(newTick).toHaveAttribute('aria-setsize', '2', { timeout: 1_500 });
  await newTick.hover();
  await expect(page.getByRole('tooltip')).toContainText('提问 2 / 2');
  await page.addStyleTag({ content: 'article { min-height: 75vh }' });
  await page.evaluate(() => scrollTo(0, 0));
  const bubble = chat.article(posted.key).locator('[data-user-message-bubble]');
  await expect(bubble).not.toBeInViewport();
  await newTick.click();
  await expect(bubble).toBeInViewport({ timeout: 1_500 });
  await chat.send([first, second!, { ...third!, answer: '' }]);
  await expect(chat.rail.getByRole('option').last()).toHaveAccessibleName('提问 3，' + third!.question, { timeout: 1_500 });
  await expect(chat.rail.getByRole('option')).toHaveCount(3);
});

test('updates and locates a new live prompt while an earlier snapshot is waiting for IndexedDB', async ({ page, context }) => {
  const [first, second, third] = rounds('写入等待', 3);
  const chat = await branchPage(page, [first!]);
  await expect(chat.rail.getByRole('option')).toHaveCount(1);
  const worker = context.serviceWorkers().find(w => w.url().endsWith('/background.js'))!;
  const hold = await holdIndexWrites(worker);
  try {
    await chat.stream(first!.key + '-a', '仍在补写上一个回答');
    await awaitPaint(page);
    await chat.send([first!, { ...second!, answer: '' }]);
    await chat.send([first!, second!, { ...third!, answer: '' }]);
    const thirdTick = chat.rail.getByRole('option', { name: '提问 3，' + third!.question, exact: true });
    await expect(thirdTick).toHaveAttribute('aria-setsize', '3', { timeout: 1_500 });
    await page.addStyleTag({ content: 'article { min-height: 75vh }' });
    await page.evaluate(() => scrollTo(0, 0));
    const bubble = chat.article(third!.key).locator('[data-user-message-bubble]');
    await expect(bubble).not.toBeInViewport();
    await thirdTick.click();
    await expect(bubble).toBeInViewport({ timeout: 1_500 });
  } finally {
    await hold.evaluate(release => release());
    await hold.dispose();
  }
  await page.getByRole('button', { name: '打开对话导航' }).click();
  await page.getByRole('tab', { name: '搜索', exact: true }).click();
  await page.getByRole('searchbox', { name: '搜索对话' }).fill(third!.question);
  await expect(page.getByRole('button', { name: /定位到搜索结果/ })).toContainText(third!.question);
});

test('the order already displayed by the rail still works while a new index read is blocked', async ({ page, context }) => {
  const id = conversationId();
  const rows = Array.from({ length: 24 }, (_, i) =>
    '<article data-message-id="m' + i + '" data-message-author-role="user">继续</article>');
  await page.route(url(id), route => route.fulfill({ contentType: 'text/html; charset=utf-8', body:
    '<!doctype html><style>article{height:100px}#feed{height:400px;overflow:auto;overflow-anchor:none}</style>' +
    '<main><div id="feed">' + rows.join('') + '</div></main>' }));
  await page.goto(url(id));
  const rail = page.getByRole('listbox', { name: '提问导航' });
  await expect(rail.getByRole('option').first()).toHaveAttribute('aria-setsize', '24');
  const hold = await holdIndexWrites(context.serviceWorkers().find(w => w.url().endsWith('/background.js'))!);
  try {
    await page.locator('#feed').evaluate((feed, rows) => {
      feed.innerHTML = '<div style="height:2000px"></div>' + rows.slice(20).join('');
      feed.scrollTop = 2000;
      feed.addEventListener('scroll', () => {
        if (feed.scrollTop < 500) feed.innerHTML = rows.join('');
      });
    }, rows);
    await awaitPaint(page);
    await rail.press('Home');
    await rail.getByRole('option', { name: '提问 1，继续', exact: true }).click();
    await expect(page.locator('[data-message-id="m0"]')).toBeInViewport({ timeout: 1400 });
    await expect(page.locator('.tm-rail-status')).toBeEmpty();
  } finally {
    await hold.evaluate(release => release());
    await hold.dispose();
  }
});

test('observes the current conversation when a previous route keeps an inactive transcript mounted', async ({ page }) => {
  const [first, second] = rounds('活动页面', 2);
  const chat = await branchPage(page, [first!]);
  await expect(chat.rail.getByRole('option')).toHaveCount(1);
  await page.evaluate(() => {
    const old = document.createElement('section');
    old.setAttribute('data-app-shell-active-page', 'false');
    old.innerHTML = '<div role="region" data-app-action-timeline-scroll><div data-thread-find-target="conversation">' +
      '<article data-message-author-role="user" data-message-id="inactive">另一会话提问</article></div></div>';
    old.hidden = true;
    document.body.prepend(old);
  });
  await chat.send([first!, { ...second!, answer: '' }]);
  await expect(chat.rail.getByRole('option').last()).toHaveAccessibleName('提问 2，' + second!.question, { timeout: 1_500 });
  await expect(chat.rail.getByRole('option', { name: /另一会话提问/ })).toHaveCount(0);
});

test('keeps a just-posted prompt when the page reloads before its database write finishes', async ({ page, context }) => {
  const [first, second] = rounds('刷新前', 2);
  const chat = await branchPage(page, [first!]);
  await expect(chat.rail.getByRole('option')).toHaveCount(1);
  const worker = context.serviceWorkers().find(w => w.url().endsWith('/background.js'))!;
  const hold = await holdIndexWrites(worker);
  try {
    await chat.stream(first!.key + '-a', '更新');
    await awaitPaint(page);
    await chat.send([first!, { ...second!, answer: '' }]);
    await expect(chat.rail.getByRole('option').last()).toHaveAccessibleName('提问 2，' + second!.question);
    await page.reload();
  } finally {
    await hold.evaluate(release => release());
    await hold.dispose();
  }
  // This fresh document has no mounted turns and its server still has only the original question.
  await expect(page.locator('[data-user-message-bubble]')).toHaveCount(0);
  await expect(chat.rail.getByRole('option').last()).toHaveAccessibleName('提问 2，' + second!.question);
});

test('keeps the edited branch active while older queued writes finish', async ({ page, context }) => {
  const [first, old] = rounds('旧轮次', 2);
  const [edit, followup] = rounds('编辑后', 2);
  const chat = await branchPage(page, [first!, old!]);
  await expect(chat.rail.getByRole('option')).toHaveCount(2);
  const worker = context.serviceWorkers().find(w => w.url().endsWith('/background.js'))!;
  const hold = await holdIndexWrites(worker);
  const latest = chat.rail.getByRole('option', { name: '提问 3，' + followup!.question, exact: true });
  const retired = chat.rail.getByRole('option', { name: new RegExp(old!.question) });
  try {
    await chat.stream(old!.key + '-a', '即将退出当前分支的回答');
    await awaitPaint(page);
    await chat.edit(old!.key, [first!, edit!]);
    await chat.send([first!, edit!, { ...followup!, answer: '' }]);
    await expect(latest).toBeVisible({ timeout: 1_500 });
    await expect(retired).toHaveCount(0);
  } finally {
    await hold.evaluate(release => release());
    await hold.dispose();
  }
  await page.getByRole('button', { name: '打开对话导航' }).click();
  await page.getByRole('tab', { name: '目录', exact: true }).click();
  await expect(page.getByRole('button', { name: '定位到 ' + followup!.question, exact: true })).toBeVisible();
  await expect(retired).toHaveCount(0);
});

test('restores only the selected branch after reloading during an edit and a follow-up write', async ({ page, context }) => {
  const [first, old] = rounds('原分支', 2);
  const [edited, followup] = rounds('现分支', 2);
  const chat = await branchPage(page, [first!, old!]);
  await page.getByRole('button', { name: '打开对话导航' }).click();
  await page.getByRole('tab', { name: '目录', exact: true }).click();
  await expect(page.getByRole('button', { name: '定位到 ' + old!.question, exact: true })).toBeVisible();
  const worker = context.serviceWorkers().find(w => w.url().endsWith('/background.js'))!;
  const hold = await holdIndexWrites(worker);
  try {
    await chat.edit(old!.key, [first!, edited!]);
    chat.server([first!, edited!]);
    await chat.send([first!, edited!, { ...followup!, answer: '' }]);
    await expect(chat.rail.getByRole('option').last()).toHaveAccessibleName('提问 3，' + followup!.question);
    await page.reload();
  } finally {
    await hold.evaluate(release => release());
    await hold.dispose();
  }
  await expect(chat.rail.getByRole('option').last()).toHaveAccessibleName('提问 3，' + followup!.question);
  await expect(chat.rail.getByRole('option', { name: new RegExp(old!.question) })).toHaveCount(0);
  await page.getByRole('button', { name: '打开对话导航' }).click();
  await page.getByRole('tab', { name: '目录', exact: true }).click();
  await expect(page.getByRole('button', { name: '定位到 ' + followup!.question, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '定位到 ' + old!.question, exact: true })).toHaveCount(0);
});

test('attaches to a slow first conversation after a SPA route change without a refresh', async ({ page }) => {
  const id = conversationId();
  await page.route('https://chatgpt.com/', r => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Loading</title><body></body>' }));
  await page.goto('https://chatgpt.com/');
  await expect(page.locator('turnmap-extension-root')).toBeAttached();
  await page.evaluate(address => history.pushState({}, '', address), url(id));
  await expect(page.getByRole('button', { name: '打开对话导航' })).toBeAttached();
  // Delay hydration beyond the former five-second mount deadline in the isolated content script.
  await page.evaluate(() => new Promise<void>(resolve => setTimeout(() => {
    const main = document.createElement('main');
    main.innerHTML = '<article data-message-author-role="user" data-message-id="slow-one">First visible question</article>';
    document.body.prepend(main);
    resolve();
  }, 5_500)));
  const rail = page.getByRole('listbox', { name: '提问导航' });
  await expect(rail.getByRole('option', { name: /First visible question/ })).toBeVisible({ timeout: 1_500 });
  await page.locator('main').evaluate(el => el.insertAdjacentHTML('beforeend',
    '<article data-message-author-role="user" data-message-id="slow-two">Second visible question</article>'));
  await expect(rail.getByRole('option').last()).toHaveAccessibleName('提问 2，Second visible question', { timeout: 1_500 });
});
