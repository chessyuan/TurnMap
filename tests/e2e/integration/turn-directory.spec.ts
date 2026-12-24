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

async function longPage(page: Page, count: number, mounted = [count - 2, count - 1, count]) {
  const id = conversationId();
  const calls: { before: number; size: number }[] = [];
  const address = 'https://chatgpt.com/g/g-p-rail/c/' + id;
  await page.route(address + '**', r => r.fulfill({ contentType: 'text/html; charset=utf-8', body:
    '<!doctype html><style>body{margin:0}#feed{height:400px;overflow:auto}article{height:280px}</style>' +
    '<main><div id="feed" role="region" data-app-action-timeline-scroll><div data-thread-find-target="conversation" ' +
    'data-chatgpt-conversation-selection-target="' + id + '">' + mounted.map(row).join('') +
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
  const retry = page.getByRole('button', { name: '重试加载目录' });
  const cursors: (string | null)[] = [];
  for (const status of [429, 503]) {
    await page.route('https://chatgpt.com/backend-api/conversations/' + id + '/messages?**', route => {
      cursors.push(new URL(route.request().url()).searchParams.get('before'));
      return route.fulfill({ status });
    }, { times: 1 });
    const action = status === 429 ? page.getByRole('button', { name: '加载更早 15 轮' }) : retry;
    await action.click();
    await expect(retry).toBeEnabled();
    await expect(first).toHaveAttribute('aria-setsize', '15');
  }
  expect(cursors).toEqual(['8', '8']);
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

test('resumes capture of new prompts after returning from a disjoint virtual window', async ({ page }) => {
  const { rail } = await longPage(page, 90);
  const feed = page.locator('[data-thread-find-target]');
  const option = rail.getByRole('option').first();
  await expect(option).toHaveAttribute('aria-setsize', '15');
  // Wait for the initial DOM capture independently of the account directory.
  await page.getByRole('button', { name: '打开对话导航' }).click();
  await page.getByRole('tab', { name: '目录', exact: true }).click();
  await expect(page.getByRole('button', { name: '定位到 继续 90', exact: true })).toBeVisible();
  await feed.evaluate((el, html) => { el.innerHTML = html; }, [2, 3, 4].map(row).join(''));
  await expect(page.getByRole('button', { name: '定位到 继续 2', exact: true })).toHaveCount(0);
  // Give the observer a delivery turn before replacing the entire window again.
  await feed.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await feed.evaluate((el, html) => { el.innerHTML = html; }, [88, 89, 90, 91].map(row).join(''));
  await expect(page.getByRole('button', { name: '定位到 继续 91', exact: true })).toBeVisible();
  await expect(option).toHaveAttribute('aria-setsize', '16');
});

test('silently joins a detached new question without collapsing the expanded rail or scrolling the chat', async ({ page }) => {
  const { rail, id, calls } = await longPage(page, 38);
  const first = rail.getByRole('option').first();
  const older = page.getByRole('button', { name: '加载更早 15 轮' });
  await expect(first).toHaveAttribute('aria-setsize', '15');
  await older.click();
  await expect(first).toHaveAttribute('aria-setsize', '30');
  const reads: (string | null)[] = [];
  await page.route('https://chatgpt.com/backend-api/conversations/' + id + '**', route => {
    const before = new URL(route.request().url()).searchParams.get('before');
    reads.push(before);
    const start = before ? 1 : 36;
    const end = before ? 8 : 39;
    const messages = Array.from({ length: end - start + 1 }, (_, i) =>
      [message(i + start, 'user'), message(i + start, 'assistant')]).flat();
    return route.fulfill({ json: { conversation_id: id, current_node: 'a39', owner: { id: 'owner-1' }, messages,
      page_info: { has_previous_page: !before, start_cursor: before ? null : '36' } } });
  });
  // The site recycled all three mounted turns. Only the fresh server page can prove the gap.
  await page.locator('#feed').evaluate((feed, html) => {
    feed.firstElementChild!.innerHTML = '<div style="height:1000px"></div>' + html;
    feed.scrollTop = 137;
    const draft = document.createElement('textarea');
    draft.value = '未发送的草稿';
    document.body.append(draft);
    draft.focus({ preventScroll: true });
  }, row(39));
  await expect(first).toHaveAttribute('aria-setsize', '31', { timeout: 7000 });
  expect(await page.locator('#feed').evaluate(el => el.scrollTop)).toBe(137);
  await expect(page.locator('textarea')).toBeFocused();
  await expect(page.locator('textarea')).toHaveValue('未发送的草稿');
  await expect(page.locator('.tm-rail-status')).toBeEmpty();
  expect(calls).toHaveLength(2);
  await older.click();
  await expect(first).toHaveAttribute('aria-setsize', '39');
  await rail.press('End');
  await expect(rail.getByRole('option', { name: '提问 39，继续 39' })).toBeInViewport();
  expect(reads).toEqual([null, '9']);
});

test('a silent refresh adds a question without shifting the line being read after navigation', async ({ page }) => {
  const { rail, id } = await longPage(page, 12);
  const first = rail.getByRole('option').first();
  await expect(first).toHaveAttribute('aria-setsize', '12');
  const feed = page.locator('#feed');
  await feed.evaluate(el => {
    const question = el.querySelector<HTMLElement>('[data-chatgpt-search-message-ids="q12"]')!;
    const article = question.parentElement!;
    article.style.height = 'auto';
    for (let i = 0; i < 150; i++) {
      const line = document.createElement('div');
      line.style.height = '40px';
      line.textContent = '正文第 ' + i + ' 行';
      article.append(line);
    }
    window.addEventListener('popstate', () => {
      const url = new URL(location.href);
      if (url.searchParams.get('messageId') !== 'q12') return;
      question.scrollIntoView();
      url.searchParams.delete('messageId');
      history.replaceState(history.state, '', url);
    });
  });
  await rail.getByRole('option', { name: /继续 12$/ }).click();
  await expect(feed.locator('[data-chatgpt-search-message-ids="q12"]')).toBeInViewport();
  await page.mouse.move(190, 200);
  await page.mouse.wheel(0, 1800);
  await expect.poll(() => feed.evaluate(el => el.scrollTop)).toBeGreaterThan(2000);
  await page.route('https://chatgpt.com/backend-api/conversations/' + id + '**', r => r.fulfill({
    json: { conversation_id: id, current_node: 'q13', owner: { id: 'owner-1' },
      messages: [message(12, 'user'), message(12, 'assistant'), message(13, 'user')],
      page_info: { has_previous_page: true, start_cursor: '12' } },
  }));
  const reading = await feed.evaluateHandle(el => {
    const line = document.elementFromPoint(190, 200)!;
    const top = line.getBoundingClientRect().top;
    const trace = { text: line.textContent, scrolls: 0, shifted: false, done: false };
    el.addEventListener('scroll', () => { trace.scrolls++; });
    function frame() {
      if (trace.done) return;
      trace.shifted ||= line !== document.elementFromPoint(190, 200) || line.getBoundingClientRect().top !== top;
      requestAnimationFrame(frame);
    }
    frame();
    window.dispatchEvent(new Event('focus'));
    return trace;
  });
  await expect(first).toHaveAttribute('aria-setsize', '13', { timeout: 6000 });
  await expect(rail.getByRole('option', { name: /继续 13$/ })).toBeAttached();
  await page.waitForTimeout(150);
  expect(await reading.evaluate(s => { s.done = true; return s; }))
    .toEqual({ text: expect.stringMatching(/^正文第 \d+ 行$/), scrolls: 0, shifted: false, done: true });
});

test('the silent refresh switch applies to an open chat, while ordinary live capture stays on', async ({ page, context }) => {
  const { rail, id, calls } = await longPage(page, 12);
  const first = rail.getByRole('option').first();
  await expect(first).toHaveAttribute('aria-setsize', '12');
  const next = context.waitForEvent('page');
  await page.keyboard.press('Alt+Shift+O');
  const options = await next;
  const toggle = options.getByRole('checkbox', { name: '静默更新导航条' });
  await expect(toggle).toBeChecked();
  try {
    await toggle.uncheck();
    await expect(options.getByRole('status')).toContainText('已保存');
    await options.reload();
    await expect(toggle).not.toBeChecked();
    await page.bringToFront();
    await page.locator('[data-thread-find-target]').evaluate((el, html) => el.insertAdjacentHTML('beforeend', html), row(13));
    await expect(first).toHaveAttribute('aria-setsize', '13');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForTimeout(1800);
    expect(calls).toHaveLength(1);
    await page.route('https://chatgpt.com/backend-api/conversations/' + id + '?**', route => route.fulfill({
      json: { conversation_id: id, current_node: 'q14', owner: { id: 'owner-1' },
        messages: [message(13, 'user'), message(13, 'assistant'), message(14, 'user')],
        page_info: { has_previous_page: true, start_cursor: '13' } },
    }));
    await toggle.check();
    await expect(options.getByRole('status')).toContainText('已保存');
    await page.bringToFront();
    await expect(first).toHaveAttribute('aria-setsize', '14', { timeout: 6000 });
    await expect(rail.getByRole('option', { name: '提问 14，继续 14' })).toBeAttached();
  } finally {
    if (!await toggle.isChecked()) {
      await toggle.check();
      await expect(options.getByRole('status')).toContainText('已保存');
    }
    await options.close();
  }
});

for (const { indexed, batches, number } of [
  { indexed: false, batches: 1, number: 986 }, { indexed: true, batches: 1, number: 986 },
  { indexed: false, batches: 4, number: 941 },
]) test('seeks prompt ' + number + ' of 1000 from a partial directory, locally indexed: ' + indexed, async ({ page }) => {
  const { rail, calls } = await longPage(page, 1000, indexed ? [986] : [998, 999, 1000]);
  await expect(rail.getByRole('option').first()).toHaveAttribute('aria-setsize', '15');
  for (let count = 2; count <= batches; count++) {
    await page.getByRole('button', { name: '加载更早 15 轮' }).click();
    await expect(rail.getByRole('option').first()).toHaveAttribute('aria-setsize', String(count * 15));
  }
  const panel = page.getByRole('button', { name: '打开对话导航' });
  await panel.click();
  await page.getByRole('tab', { name: '目录', exact: true }).click();
  await expect(page.getByRole('button', { name: '定位到 继续 ' + (indexed ? 986 : 1000), exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  const feed = page.locator('#feed');
  const trace = await feed.evaluateHandle((el, rows) => {
    const layer = el.firstElementChild!;
    const state = { minimum: Infinity, requests: [] as string[], positions: [] as number[] };
    const spacer = (n: number) => '<div style="height:' + n * 280 + 'px"></div>';
    el.setAttribute('style', 'overflow-anchor:none');
    function render() {
      const first = Math.max(0, Math.floor(el.scrollTop / 280) - 1);
      const end = Math.min(first + 5, rows.length);
      state.minimum = Math.min(state.minimum, el.scrollTop);
      if (state.positions.at(-1) !== el.scrollTop) state.positions.push(el.scrollTop);
      layer.innerHTML = spacer(first) + rows.slice(first, end).join('') + spacer(rows.length - end);
    }
    layer.innerHTML = spacer(rows.length);
    el.scrollTop = el.scrollHeight;
    render();
    el.addEventListener('scroll', render);
    window.addEventListener('popstate', () => {
      const url = new URL(location.href);
      state.requests.push(String(url.searchParams.get('messageId')));
      url.searchParams.delete('messageId');
      history.replaceState(history.state, '', url);
    });
    return state;
  }, Array.from({ length: 1000 }, (_, i) => row(i + 1)));
  await rail.press('Home');
  const first = rail.getByRole('option', { name: '提问 1，继续 ' + number });
  await expect(first).toBeInViewport();
  await first.click({ timeout: 5000 });
  const target = feed.locator('[data-chatgpt-search-message-ids="q' + number + '"]');
  await expect(target).toBeInViewport({ ratio: 1, timeout: 7000 });
  await expect(page.locator('.tm-rail-status')).toBeEmpty();
  const { minimum, requests, positions } = await trace.jsonValue();
  expect(positions).toHaveLength(2);
  expect(minimum).toBeGreaterThan((number - 10) * 280);
  expect(requests).toEqual(['q' + number]);
  expect(calls).toHaveLength(batches);
});

test('keyboard focus stays on the newly opened earlier batch', async ({ page }) => {
  const { rail } = await longPage(page, 90);
  const older = page.getByRole('button', { name: '加载更早 15 轮' });
  await expect(rail.getByRole('option', { selected: true })).toHaveAccessibleName(/继续 88$/u);
  await older.press('Enter');
  await expect(rail.getByRole('option').first()).toHaveAttribute('aria-setsize', '30');
  await page.keyboard.press('Tab');
  await expect(rail).toBeFocused();
  await expect(rail.locator('[data-focus]')).toHaveAccessibleName('提问 1，继续 61');
  await rail.press('ArrowDown');
  await expect(rail.locator('[data-focus]')).toHaveAccessibleName('提问 2，继续 62');
});

test('paginates 1200 long rounds with three mounted and opens twelve distant prompts', async ({ page, context }) => {
  test.setTimeout(90_000);
  const count = 1200;
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const { rail, calls, address } = await longPage(page, count);
  const option = rail.getByRole('option').first();
  await expect(option).toHaveAttribute('aria-setsize', '15');
  const next = context.waitForEvent('page');
  await page.keyboard.press('Alt+Shift+O');
  const options = await next;
  const setting = options.getByRole('spinbutton', { name });
  const feed = page.locator('#feed');
  try {
    await setting.fill('100');
    await setting.press('Tab');
    await expect(options.getByRole('status')).toContainText('已保存');
    const earlier = page.getByRole('button', { name: '加载更早 100 轮' });
    const trace = await feed.evaluateHandle(el => {
      el.scrollTop = 113;
      const state = { frames: 0, drift: 0, maxTicks: 0, running: true };
      const sample = () => {
        if (!state.running) return;
        state.frames++;
        state.drift = Math.max(state.drift, Math.abs(el.scrollTop - 113));
        const host = document.querySelector('turnmap-extension-root');
        state.maxTicks = Math.max(state.maxTicks, host!.shadowRoot!.querySelectorAll('.tm-rail-option').length);
        requestAnimationFrame(sample);
      };
      sample();
      return state;
    });
    let shown = 15;
    while (shown < count) {
      await earlier.click();
      shown = Math.min(count, shown + 100);
      await expect(option).toHaveAttribute('aria-setsize', String(shown));
    }
    await expect(earlier).toHaveCount(0);
    const samples = await trace.evaluate(s => { s.running = false; return s; });
    await trace.dispose();
    expect(samples.frames).toBeGreaterThan(1);
    expect(samples.drift).toBe(0);
    expect(samples.maxTicks).toBeLessThanOrEqual(32);
    expect(calls.map(c => c.size)).toEqual([15, ...Array<number>(12).fill(100)]);
    expect(new Set(calls.map(c => c.before)).size).toBe(13);
    expect(await feed.locator('article').count()).toBe(3);

    // Emulate the site's native router mounting just the selected virtual window.
    const requests = await feed.evaluateHandle((el, total) => {
      const ids: number[] = [];
      const turns = el.querySelector('[data-thread-find-target]')!;
      const template = turns.querySelector('article')!;
      window.addEventListener('popstate', () => {
        const url = new URL(location.href);
        const key = url.searchParams.get('messageId');
        if (!key) return;
        const target = Number(key.slice(1));
        ids.push(target);
        const rows = [target - 1, target, target + 1].filter(n => n > 0 && n <= total).map(n => {
          const article = template.cloneNode(true) as HTMLElement;
          article.dataset.turnKey = 'turn-' + n;
          const unit = article.querySelector<HTMLElement>('[data-chatgpt-search-unit-key]')!;
          unit.dataset.chatgptSearchUnitKey = 'turn-' + n + ':user';
          unit.dataset.chatgptSearchMessageIds = 'q' + n;
          unit.firstElementChild!.textContent = '继续 ' + n;
          return article;
        });
        turns.replaceChildren(...rows);
        turns.querySelector('[data-chatgpt-search-message-ids="' + key + '"]')!.scrollIntoView({ block: 'start' });
        url.searchParams.delete('messageId');
        history.replaceState(history.state, '', url);
      });
      return ids;
    }, count);
    const targets = [1, 1199, 44, 1130, 500, 14, 1024, 90, 1200, 2, 1198, 600];
    for (const number of targets) {
      const target = feed.locator('[data-chatgpt-search-message-ids="q' + number + '"]');
      await expect(target).toHaveCount(0);
      await rail.evaluate((el, n) => {
        el.scrollTop = (n - 1) * parseFloat(getComputedStyle(el).getPropertyValue('--pitch'));
      }, number);
      const tick = rail.getByRole('option', { name: '提问 ' + number + '，继续 ' + number, exact: true });
      await expect(tick).toBeInViewport();
      await tick.click({ timeout: 5000 });
      await expect(target).toBeInViewport({ ratio: 1 });
      await expect(page).toHaveURL(address);
    }
    expect(await requests.jsonValue()).toEqual(targets);
    expect(calls).toHaveLength(13);
    expect(errors).toEqual([]);
    console.info('Long directory stress', JSON.stringify({ rounds: count, pageReads: calls.length,
      longAnswerCharacters: count * '长回答内容。'.repeat(2000).length, jumps: targets.length, ...samples }));
  } finally {
    await setting.fill('15');
    await setting.press('Tab');
    await expect(options.getByRole('status')).toContainText('已保存');
    await options.close();
  }
});

// The directory response can beat React's new transcript, even on a very fast connection.
async function switchBeforeMount(page: Page, stage: 'absent' | 'old' | 'empty') {
  const { rail } = await longPage(page, 30);
  await expect(rail.getByRole('option').first()).toHaveAttribute('aria-setsize', '15');
  const id = conversationId();
  const path = '/c/' + id + '?keep=1#here';
  await page.route('https://chatgpt.com/backend-api/conversations/' + id + '**', r => r.fulfill({
    json: { conversation_id: id, current_node: 'q4', messages: [1, 2, 3, 4].map(n => message(n, 'user')),
      page_info: { has_previous_page: false } },
  }));
  const requests = await page.evaluateHandle(({ id, path, stage, turns }) => {
    const calls: string[] = [];
    const main = document.querySelector('main')!;
    if (stage === 'absent') main.remove();
    if (stage === 'empty') {
      const root = main.querySelector<HTMLElement>('[data-thread-find-target]')!;
      root.dataset.chatgptConversationSelectionTarget = id;
      root.replaceChildren();
    }
    history.pushState({ draft: 'kept' }, '', path);
    window.addEventListener('popstate', () => {
      const address = new URL(location.href);
      const key = address.searchParams.get('messageId');
      if (!key) return;
      calls.push(key);
      const live = document.querySelector('[data-ready]');
      if (live && (key === 'q1' || key === 'q2')) {
        live.insertAdjacentHTML('afterbegin', turns[key]);
        live.querySelector('[data-chatgpt-search-message-ids="' + key + '"]')!.scrollIntoView();
      }
      address.searchParams.delete('messageId');
      history.replaceState(history.state, '', address);
    });
    return calls;
  }, { id, path, stage, turns: { q1: row(1), q2: row(2) } });
  const mount = () => page.evaluate(({ id, html }) => {
    document.querySelector('main')?.remove();
    document.body.insertAdjacentHTML('afterbegin', '<main><div id="feed" role="region" data-app-action-timeline-scroll>' +
      '<div data-thread-find-target="conversation" data-chatgpt-conversation-selection-target="' + id +
      '">' + html + '</div></div></main>');
    // A virtual list binds its scroll handler at layout, after inserting the first rows.
    requestAnimationFrame(() => document.querySelector('[data-thread-find-target]')!.setAttribute('data-ready', ''));
  }, { id, html: row(3) + row(4) });
  const tick = (n: number) => rail.getByRole('option', { name: '提问 ' + n + '，继续 ' + n, exact: true });
  return { tick, mount, requests, path };
}

for (const stage of ['absent', 'old', 'empty'] as const) {
  test('first click after switching waits for the new transcript: ' + stage, async ({ page }) => {
    const { tick, mount, requests, path } = await switchBeforeMount(page, stage);
    await tick(1).click();
    expect(await requests.jsonValue()).toEqual([]);
    await mount();
    await expect(page.locator('[data-ready] [data-chatgpt-search-message-ids="q1"]')).toBeInViewport({ ratio: 1, timeout: 2000 });
    await expect(page.locator('.tm-rail-status')).toBeEmpty();
    expect(await requests.jsonValue()).toEqual(['q1']);
    expect(page.url()).toBe('https://chatgpt.com' + path);
    expect(await page.evaluate(() => history.state.draft)).toBe('kept');
  });
}

test('only the last click survives a switch while the new transcript is loading', async ({ page }) => {
  const { tick, mount, requests } = await switchBeforeMount(page, 'empty');
  await tick(1).click();
  await tick(2).click();
  await mount();
  await expect(page.locator('[data-ready] [data-chatgpt-search-message-ids="q2"]')).toBeInViewport({ ratio: 1, timeout: 2000 });
  expect(await requests.jsonValue()).toEqual(['q2']);
});

test('a wheel gesture cancels a pending first click without losing later navigation', async ({ page }) => {
  const { tick, mount, requests } = await switchBeforeMount(page, 'absent');
  await tick(1).click();
  const status = page.locator('.tm-rail-status');
  await expect(status).toContainText('正在定位');
  await expect(status).not.toContainText('轻滚');
  await page.mouse.move(130, 110);
  await page.mouse.wheel(0, 120);
  await expect(status).toBeEmpty();
  await mount();
  await tick(2).click();
  await expect(page.locator('[data-ready] [data-chatgpt-search-message-ids="q2"]')).toBeInViewport();
  expect(await requests.jsonValue()).toEqual(['q2']);
});

test('leaving the loading chat drops its click even when returning to the same URL', async ({ page }) => {
  const { tick, mount, requests, path } = await switchBeforeMount(page, 'old');
  await tick(1).click();
  await page.evaluate(next => {
    history.pushState({}, '', next);
    document.querySelector('main')!.innerHTML = '<p data-message-author-role="user" data-message-id="other">Other chat</p>';
  }, '/c/' + conversationId());
  await expect(page.getByRole('option', { name: /Other chat/ })).toBeVisible();
  await page.evaluate(path => {
    document.querySelector('main')!.remove();
    history.pushState({}, '', path);
  }, path);
  await expect(tick(1)).toBeVisible();
  await mount();
  await expect(tick(3)).toHaveAttribute('aria-current', 'location');
  expect(await requests.jsonValue()).toEqual([]);
});

test('an indexed click before a returning chat mounts works without a directory response', async ({ page }) => {
  const { rail, address, id } = await longPage(page, 4, [1, 2, 3, 4]);
  await page.getByRole('button', { name: '打开对话导航' }).click();
  await page.getByRole('tab', { name: '目录', exact: true }).click();
  await expect(page.getByRole('button', { name: '定位到 继续 1', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.route('https://chatgpt.com/backend-api/conversations/' + id + '**', r => r.fulfill({ status: 503 }));
  await page.evaluate(() => {
    history.pushState({}, '', '/');
    document.querySelector('main')!.remove();
  });
  await expect(rail).toHaveCount(0);
  await page.evaluate(address => history.pushState({}, '', address), address);
  const first = rail.getByRole('option', { name: '提问 1，继续 1', exact: true });
  await first.click();
  await expect(page.locator('.tm-rail-status')).toContainText('定位');
  await page.evaluate(html => {
    document.body.insertAdjacentHTML('afterbegin', '<main><div id="feed">' + html + '</div></main>');
    const feed = document.querySelector('#feed')!;
    feed.scrollTop = feed.scrollHeight;
  }, [1, 2, 3, 4].map(row).join(''));
  await expect(page.locator('[data-chatgpt-search-message-ids="q1"]')).toBeInViewport({ ratio: 1 });
  await expect(first).toHaveAttribute('aria-current', 'location');
  await expect(page.locator('.tm-rail-status')).toBeEmpty();
  expect(page.url()).toBe(address);
});

test('discards an outstanding older page after switching conversations in the same tab', async ({ page }) => {
  const { rail, id } = await longPage(page, 150);
  const option = rail.getByRole('option').first();
  await expect(option).toHaveAttribute('aria-setsize', '15');
  const other = conversationId();
  const otherPath = '/c/' + other;
  await page.route('https://chatgpt.com/backend-api/conversations/' + other + '**', r => r.fulfill({
    json: { conversation_id: other, current_node: 'q4', messages: [message(3, 'user'), message(4, 'user')],
      page_info: { has_previous_page: false } },
  }));
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let finished!: () => void;
  const responseDone = new Promise<void>(resolve => { finished = resolve; });
  await page.route('https://chatgpt.com/backend-api/conversations/' + id + '/messages?**', async route => {
    try {
      await gate;
      await route.fulfill({ json: { conversation_id: id, current_node: 'a150', messages: [message(135, 'user')],
        page_info: { has_previous_page: false } } });
    } finally { finished(); }
  });
  const pending = page.waitForRequest(req => req.url().includes(id + '/messages?'));
  await page.getByRole('button', { name: '加载更早 15 轮' }).click();
  await pending;
  try {
    await expect(rail).toHaveAttribute('aria-busy', 'true');
    await page.evaluate(({ other, otherPath, html }) => {
      history.pushState(null, '', otherPath);
      const turns = document.querySelector<HTMLElement>('[data-thread-find-target]')!;
      turns.dataset.chatgptConversationSelectionTarget = other;
      turns.innerHTML = html;
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, { other, otherPath, html: row(4) });
    await expect(option).toHaveAttribute('aria-setsize', '2');
  } finally { release(); }
  await responseDone;
  await expect(rail.getByRole('option')).toHaveCount(2);
  await expect(option).toHaveAccessibleName('提问 1，继续 3');
  await expect(rail.getByRole('option').last()).toHaveAccessibleName('提问 2，继续 4');
  await expect(page.getByRole('button', { name: /加载更早/ })).toHaveCount(0);
});
