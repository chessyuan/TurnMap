import type { Page } from '@playwright/test';
import { expect, test } from '../../support/extension';
import { conversationId } from './conversation';

const name = '每批加载轮数';
const row = (n: number) => '<article data-turn-key="turn-' + n + '"><div data-chatgpt-search-unit-key="turn-' + n +
  ':user" data-chatgpt-search-message-ids="q' + n + '"><div data-user-message-bubble="true">继续 ' + n + '</div></div></article>';
const message = (n: number, role: 'user' | 'assistant') => ({
  id: (role === 'user' ? 'q' : 'a') + n, author: { role }, recipient: 'all',
  content: { content_type: 'text', parts: [(role === 'user' ? '继续 ' : '长回答内容。'.repeat(2000)) + n] },
});

async function longPage(page: Page, count: number) {
  const id = conversationId();
  const calls: { before: number; size: number }[] = [];
  const address = 'https://chatgpt.com/g/g-p-rail/c/' + id;
  await page.route(address + '**', r => r.fulfill({ contentType: 'text/html; charset=utf-8', body:
    '<!doctype html><style>body{margin:0}#feed{height:400px;overflow:auto}article{height:280px}</style>' +
    '<main><div id="feed" role="region" data-app-action-timeline-scroll><div data-thread-find-target="conversation" ' +
    'data-chatgpt-conversation-selection-target="' + id + '">' + [count - 2, count - 1, count].map(row).join('') +
    '</div></div></main>' }));
  await page.route('https://chatgpt.com/api/auth/session', r => r.fulfill({ json: { accessToken: 'isolated-fixture' } }));
  await page.route('https://chatgpt.com/backend-api/conversations/' + id + '**', r => {
    const url = new URL(r.request().url());
    const before = Number(url.searchParams.get('before') ?? count + 1), size = Number(url.searchParams.get('num_turns'));
    calls.push({ before, size });
    if (r.request().headers()['chatgpt-project-id'] !== 'g-p-rail' ||
        (before !== count + 1 && (!url.pathname.endsWith('/messages') || r.request().headers()['chatgpt-conv-owner-id'] !== 'owner-1'))) {
      return r.fulfill({ status: 400 });
    }
    const start = Math.max(1, before - size);
    const messages = Array.from({ length: before - start }, (_, i) => [message(start + i, 'user'), message(start + i, 'assistant')]).flat();
    return r.fulfill({ json: { conversation_id: id, current_node: 'a' + count, owner: { id: 'owner-1' }, messages,
      page_info: { has_previous_page: start > 1, start_cursor: start > 1 ? String(start) : null } } });
  });
  await page.goto(address);
  const rail = page.getByRole('listbox', { name: '提问导航' });
  return { rail, calls, id, address };
}

test('loads 15 of 38 rounds with three mounted, adds earlier batches without scrolling and opens an unmounted prompt by ID', async ({ page }) => {
  const { rail, calls } = await longPage(page, 38);
  const feed = page.locator('#feed');
  await feed.evaluate(el => { el.scrollTop = 113; });
  const first = rail.getByRole('option').first();
  await expect(first).toHaveAttribute('aria-setsize', '15');
  await expect(first).toHaveAccessibleName(/继续 24$/);
  await first.hover();
  await expect(page.getByRole('tooltip')).toContainText('已加载');
  expect(calls).toEqual([{ before: 39, size: 15 }]);
  const older = page.getByRole('button', { name: '加载更早 15 轮' });
  await older.click();
  await expect(first).toHaveAttribute('aria-setsize', '30');
  await expect(rail.getByRole('option', { name: /继续 9$/ })).toBeInViewport();
  await older.click();
  await expect(first).toHaveAttribute('aria-setsize', '38');
  await expect(older).toHaveCount(0);
  expect(calls).toEqual([{ before: 39, size: 15 }, { before: 24, size: 15 }, { before: 9, size: 15 }]);
  expect(await feed.evaluate(el => el.scrollTop)).toBe(113);
  expect(await feed.locator('article').count()).toBe(3);
  await rail.press('Home');
  const target = feed.locator('[data-chatgpt-search-message-ids="q1"]');
  await expect(target).toHaveCount(0);
  await page.evaluate(html => window.addEventListener('popstate', () => {
    const url = new URL(location.href);
    if (url.searchParams.get('messageId') !== 'q1') return;
    const turns = document.querySelector('[data-thread-find-target]')!;
    turns.insertAdjacentHTML('afterbegin', html);
    document.querySelector('#feed')!.scrollTop = 0;
    url.searchParams.delete('messageId');
    history.replaceState(history.state, '', url);
  }), row(1));
  await rail.getByRole('option', { name: /继续 1$/ }).click();
  await expect(target).toBeInViewport();
});

test('keeps the recent batch during a failed older read and retries that cursor without moving the chat', async ({ page }) => {
  const { rail, id, calls } = await longPage(page, 22);
  const first = rail.getByRole('option').first();
  await expect(first).toHaveAttribute('aria-setsize', '15');
  const feed = page.locator('#feed');
  await feed.evaluate(el => { el.scrollTop = 78; });
  await page.route('https://chatgpt.com/backend-api/conversations/' + id + '/messages?**',
    route => route.fulfill({ status: 503 }), { times: 1 });
  await page.getByRole('button', { name: '加载更早 15 轮' }).click();
  const retry = page.getByRole('button', { name: '重试加载目录' });
  await expect(retry).toBeEnabled();
  await expect(first).toHaveAttribute('aria-setsize', '15');
  await retry.click();
  await expect(first).toHaveAttribute('aria-setsize', '22');
  expect(calls).toEqual([{ before: 23, size: 15 }, { before: 8, size: 15 }]);
  expect(await feed.evaluate(el => el.scrollTop)).toBe(78);
});

test('a legacy account graph yields only the selected branch and serves the next batch without another history read', async ({ page }) => {
  const id = conversationId(), address = 'https://chatgpt.com/c/' + id;
  await page.route(address, r => r.fulfill({ contentType: 'text/html; charset=utf-8', body: '<main>' + row(23) + '</main>' }));
  await page.route('https://chatgpt.com/api/auth/session', r => r.fulfill({ json: { accessToken: 'isolated-fixture' } }));
  const paths: string[] = [];
  await page.route('https://chatgpt.com/backend-api/conversations/' + id + '**', r => {
    paths.push('paged'); return r.fulfill({ status: 404 });
  });
  await page.route('https://chatgpt.com/backend-api/conversation/' + id, r => {
    paths.push('tree');
    const mapping: Record<string, { parent: string | null; message: ReturnType<typeof message> | null; children: string[] }> = {
      root: { parent: null, message: null, children: [] },
    };
    let parent = 'root';
    for (let n = 1; n <= 23; n++) {
      for (const role of ['user', 'assistant'] as const) {
        const msg = message(n, role);
        mapping[parent]!.children.push(msg.id);
        mapping[msg.id] = { parent, message: msg, children: [] };
        parent = msg.id;
      }
    }
    mapping.root!.children.push('q999');
    mapping.q999 = { parent: 'root', message: message(999, 'user'), children: [] };
    return r.fulfill({ json: { id, mapping, current_node: parent } });
  });
  await page.goto(address);
  const rail = page.getByRole('listbox', { name: '提问导航' });
  await expect(rail.getByRole('option').first()).toHaveAttribute('aria-setsize', '15');
  await expect(rail.getByRole('option').first()).toHaveAccessibleName(/继续 9$/);
  await page.getByRole('button', { name: '加载更早 15 轮' }).click();
  await expect(rail.getByRole('option').first()).toHaveAttribute('aria-setsize', '23');
  await rail.press('End');
  await expect(rail.getByRole('option').last()).toHaveAccessibleName(/继续 23$/);
  expect(paths).toEqual(['paged', 'tree']);
});

test('a custom batch size persists across reloads and controls the first and next request', async ({ page, context }) => {
  const { rail, calls } = await longPage(page, 32);
  const next = context.waitForEvent('page');
  await page.keyboard.press('Alt+Shift+O');
  const options = await next;
  const setting = options.getByRole('spinbutton', { name });
  await expect(setting).toHaveValue('15');
  try {
    await setting.fill('7');
    await setting.press('Tab');
    await expect(options.getByRole('status')).toContainText('已保存');
    await page.reload();
    await expect(rail.getByRole('option').first()).toHaveAttribute('aria-setsize', '7');
    await page.getByRole('button', { name: '加载更早 7 轮' }).click();
    await expect(rail.getByRole('option').first()).toHaveAttribute('aria-setsize', '14');
    expect(calls.slice(-2)).toEqual([{ before: 33, size: 7 }, { before: 26, size: 7 }]);
  } finally {
    await setting.fill('15');
    await setting.press('Tab');
    await expect(options.getByRole('status')).toContainText('已保存');
    await options.close();
  }
});
