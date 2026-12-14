import { expect, test } from '../../support/extension';
import { conversationId, url } from './conversation';

test('a real wheel gesture on a parked shell finishes the original rail jump', async ({ page }) => {
  const id = conversationId();
  await page.route(url(id), route => route.fulfill({ contentType: 'text/html; charset=utf-8',
    body: '<!doctype html><style>#feed{height:300px;width:640px;overflow:auto}section{height:320px}</style>' +
      '<main><div id="feed"><section data-turn-id-container="group">'+
      '<p data-message-id="old" data-message-author-role="user">继续</p></section><div style="height:2000px"></div>' +
      '<section><p data-message-id="new" data-message-author-role="user">继续</p></section></div></main>' }));
  await page.goto(url(id));
  const rail = page.getByRole('listbox', { name: '提问导航' });
  const old = rail.getByRole('option', { name: '提问 1，继续' });
  await expect(old).toBeVisible();
  await page.locator('#feed').evaluate(feed => {
    const shell = feed.querySelector('section')!;
    const body = shell.firstElementChild!;
    body.remove();
    feed.scrollTop = feed.scrollHeight;
    feed.addEventListener('wheel', event => {
      const box = shell.getBoundingClientRect();
      if (event.isTrusted && box.top < feed.getBoundingClientRect().bottom) setTimeout(() => shell.append(body), 180);
    }, { passive: true });
  });
  await old.click();
  await expect(page.locator('[data-turn-id-container="group"]')).toBeInViewport();
  await expect(page.locator('.tm-rail-status')).toContainText('轻滚');
  await page.mouse.move(100, 100);
  await page.mouse.wheel(0, 12);
  await expect(page.locator('[data-message-id="old"]')).toBeInViewport();
  await expect(page.locator('.tm-rail-status')).toHaveText('');
  await expect(old).toHaveAttribute('aria-current', 'location');
});

test('loads successive older pages when prepending history leaves the scroller at the same edge', async ({ page }) => {
  const id = conversationId();
  const messages = Array.from({ length: 80 }, (_, i) =>
    '<article data-message-author-role="user" data-message-id="p' + i + '">继续</article>');
  await page.route(url(id), route => route.fulfill({ contentType: 'text/html; charset=utf-8',
    body: '<!doctype html><style>#feed{overflow:auto;overflow-anchor:none;height:300px}article{height:90px}</style>' +
      '<main><div id="feed">' + messages.join('') + '</div></main>' }));
  await page.goto(url(id));
  const rail = page.getByRole('listbox', { name: '提问导航' });
  await expect(rail.getByRole('option').first()).toHaveAttribute('aria-setsize', '80');
  await page.locator('#feed').evaluate((feed, messages) => {
    let first = 72;
    feed.innerHTML = messages.slice(first).join('');
    feed.scrollTop = feed.scrollHeight;
    let loading = false;
    feed.addEventListener('scroll', () => {
      if (feed.scrollTop > 1 || !first || loading) return;
      loading = true;
      window.setTimeout(() => {
        feed.insertAdjacentHTML('afterbegin', messages.slice(first - 8, first).join(''));
        first -= 8;
        loading = false;
      }, 140);
    });
  }, messages);
  await expect(page.locator('[data-message-id="p6"]')).toHaveCount(0);
  // Let the rail follow the fixture's scroll to the last eight questions before pressing Home.
  const currentQuestion = rail.locator('[aria-current="location"]');
  await expect.poll(async () => Number(await currentQuestion.getAttribute('aria-posinset'))).toBeGreaterThan(72);
  await rail.press('Home');
  await rail.getByRole('option', { name: '提问 7，继续', exact: true }).click();
  await expect(page.locator('[data-message-id="p6"]')).toBeInViewport({ timeout: 8_000 });
});

for (const recycled of [false, true]) test('discards stale positions after a same-height reflow, reused slot=' + recycled, async ({ page }) => {
  const id = conversationId();
  const rows = Array.from({ length: 100 }, (_, i) =>
    '<article data-message-author-role="user" data-message-id="m' + i + '">继续</article>');
  const initial = rows.map((row, i) => i === 40 && recycled ? '<div data-turn-key="slot">' + row + '</div>' : row);
  await page.route(url(id), route => route.fulfill({ contentType: 'text/html; charset=utf-8', body:
    '<!doctype html><style>body{margin:0}#feed{height:400px;overflow:auto;overflow-anchor:none}' +
    '#rows{height:10000px}article{height:100px}article.small{height:1px;overflow:hidden}</style>' +
    '<main><div id="feed"><div id="rows">' +
    initial.map((row, i) => i < 40 ? row.replace('<article ', '<article class="small" ') : row).join('') +
    '</div></div></main>' }));
  await page.goto(url(id));
  const rail = page.getByRole('listbox', { name: '提问导航' });
  await expect(rail.getByRole('option').first()).toHaveAttribute('aria-setsize', '100');
  const feed = page.locator('#feed');
  await feed.evaluate((el, { rows, recycled }) => {
    const layer = el.firstElementChild!;
    function render() {
      const from = Math.max(0, Math.floor(el.scrollTop / 100) - 1);
      layer.innerHTML = (recycled ? '<div data-turn-key="slot">' + rows[0] + '</div>' : '') +
        '<div style="height:' + Math.max(0, from * 100 - (recycled ? 100 : 0)) + 'px"></div>' +
        rows.slice(from, from + 7).join('');
    }
    el.scrollTop = 9100;
    render();
    el.addEventListener('scroll', render);
  }, { rows, recycled });
  await expect(feed.locator('[data-message-id="m40"]')).toHaveCount(0);
  await rail.evaluate(el => { el.scrollTop = 40 * parseFloat(getComputedStyle(el).getPropertyValue('--pitch')); });
  const path = await feed.evaluateHandle(el => {
    const path = [el.scrollTop];
    el.addEventListener('scroll', () => { if (path.at(-1) !== el.scrollTop) path.push(el.scrollTop); });
    return path;
  });
  await rail.getByRole('option', { name: '提问 41，继续', exact: true }).click();
  await page.waitForTimeout(850);
  const stops = await path.jsonValue();
  console.info('Reused timeline', recycled, stops);
  expect(Math.min(...stops)).toBeGreaterThan(3600);
  await expect(feed.locator('[data-message-id="m40"]')).toBeInViewport({ timeout: 1200 });
  await expect(page.locator('.tm-rail-status')).toBeEmpty();
});

test('recovers an unmounted target in a thousand-turn timeline when the site consumes the link without moving', async ({ page }) => {
  const id = conversationId();
  const rows = Array.from({ length: 1000 }, (_, i) =>
    '<article data-message-author-role="user" data-message-id="m' + i + '">继续</article>');
  await page.route(url(id), route => route.fulfill({ contentType: 'text/html; charset=utf-8', body:
    '<!doctype html><style>#thread{height:400px;overflow:auto;overflow-anchor:none}article{height:100px}</style>' +
    '<main><div id="thread" role="region" data-app-action-timeline-scroll><div data-thread-find-target="conversation" ' +
    'data-chatgpt-conversation-selection-target="' + id + '">' + rows.join('') + '</div></div></main>',
  }));
  await page.goto(url(id));
  const rail = page.getByRole('listbox', { name: '提问导航' });
  await expect(rail.getByRole('option').first()).toHaveAttribute('aria-setsize', '1000', { timeout: 15_000 });
  await page.locator('#thread').evaluate((feed, rows) => {
    const layer = feed.firstElementChild!;
    const render = () => {
      const start = Math.max(0, Math.floor(feed.scrollTop / 100) - 2);
      const end = Math.min(1000, start + 9);
      layer.innerHTML = '<div style="height:' + start * 100 + 'px"></div>' + rows.slice(start, end).join('') +
        '<div style="height:' + (1000 - end) * 100 + 'px"></div>';
    };
    feed.scrollTop = feed.scrollHeight;
    render();
    feed.addEventListener('scroll', render);
    window.addEventListener('popstate', () => {
      const address = new URL(location.href);
      feed.setAttribute('data-request', String(address.searchParams.get('messageId')));
      address.searchParams.delete('messageId');
      history.replaceState(history.state, '', address);
    });
  }, rows);
  for (const n of [1, 513, 1000]) {
    const target = page.locator('[data-message-id="m' + (n - 1) + '"]');
    await expect(target).toHaveCount(0);
    await rail.evaluate((el, n) => {
      el.scrollTop = (n - 1) * parseFloat(getComputedStyle(el).getPropertyValue('--pitch'));
    }, n);
    const path = await page.locator('#thread').evaluateHandle(feed => {
      const stops = [feed.scrollTop];
      function sample() {
        if (stops.at(-1) !== feed.scrollTop) stops.push(feed.scrollTop);
        requestAnimationFrame(sample);
      }
      requestAnimationFrame(sample);
      return stops;
    });
    await rail.getByRole('option', { name: '提问 ' + n + '，继续', exact: true }).click();
    await expect(page.locator('#thread')).toHaveAttribute('data-request', 'm' + (n - 1));
    await expect(target).toBeInViewport({ ratio: 1, timeout: 8000 });
    await expect(page.locator('.tm-rail-status')).toBeEmpty();
    const stops = await path.jsonValue();
    console.log('Virtual list scroll offsets', n, stops);
    expect.soft(stops).toHaveLength(2);
    expect(await page.locator('article').count()).toBeLessThanOrEqual(9);
  }
});

test('reuses measured offsets for uneven virtual rows without visiting intermediate questions', async ({ page }) => {
  const id = conversationId();
  const tops = [0];
  const rows = Array.from({ length: 120 }, (_, i) => {
    const height = 120 + (137 * i % 631) + (i === 48 ? 22000 : 0);
    tops.push(tops.at(-1)! + height);
    return '<article style="height:' + height + 'px"><div data-message-author-role="user" data-message-id="r' +
      i + '">继续</div></article>';
  });
  await page.route(url(id), route => route.fulfill({ contentType: 'text/html; charset=utf-8', body:
    '<!doctype html><style>body{margin:0}#feed{height:400px;overflow:auto;overflow-anchor:none}</style>' +
    '<main><div id="feed">' + rows.join('') + '</div></main>' }));
  await page.goto(url(id));
  const rail = page.getByRole('listbox', { name: '提问导航' });
  await expect(rail.getByRole('option').first()).toHaveAttribute('aria-setsize', '120');
  await expect(rail.locator('[aria-current]')).toHaveCount(1);
  const path = await page.locator('#feed').evaluateHandle((feed, { rows, tops }) => {
    const offsets = [feed.scrollTop];
    const spacer = (n: number) => '<div style="height:' + n + 'px"></div>';
    function render() {
      const first = Math.max(0, tops.findIndex(t => t > feed.scrollTop) - 2);
      const end = Math.min(rows.length, first + 6);
      feed.innerHTML = spacer(tops[first]!) + rows.slice(first, end).join('') + spacer(tops.at(-1)! - tops[end]!);
    }
    function sample() {
      if (offsets.at(-1) !== feed.scrollTop) offsets.push(feed.scrollTop);
      requestAnimationFrame(sample);
    }
    render();
    requestAnimationFrame(sample);
    feed.addEventListener('scroll', render);
    return offsets;
  }, { rows, tops });
  for (const n of [92, 17, 106]) {
    await rail.evaluate((el, n) => {
      el.scrollTop = n * parseFloat(getComputedStyle(el).getPropertyValue('--pitch'));
    }, n);
    const target = page.locator('[data-message-id="r' + n + '"]');
    await expect(target).toHaveCount(0);
    await rail.getByRole('option', { name: '提问 ' + (n + 1) + '，继续', exact: true }).click();
    await expect(target).toBeInViewport({ ratio: 1, timeout: 8000 });
    await expect.poll(() => target.evaluate(el => el.contains(document.elementFromPoint(100, el.getBoundingClientRect().top + 6)))).toBe(true);
    await expect(page.locator('.tm-rail-status')).toBeEmpty();
    await page.waitForTimeout(180);
  }
  console.log('Uneven virtual list scroll offsets', await path.jsonValue());
  expect(await path.jsonValue()).toHaveLength(4);
});

for (const reverse of [false, true]) {
  test('rail seeks both ways in 1,000 indexed turns with ' + (reverse ? 'reversed' : 'normal') + ' scrolling', async ({ page }) => {
    const id = conversationId();
    const size = 1000;
    const height = (i: number) => i === 124 ? 50_000 : i < 220 ? 180 : 48;
    const rows = Array.from({ length: size }, (_, i) =>
      '<article style="height:' + height(i) + 'px"><p data-message-author-role="user" data-message-id="m' +
      i + '">继续</p></article>');
    const offsets = [0];
    for (let i = 0; i < size; i++) offsets.push(offsets[i]! + height(i));
    let body = rows.join('');
    await page.route(url(id), route => route.fulfill({ contentType: 'text/html; charset=utf-8', body:
      '<!doctype html><style>#thread{height:360px;width:72vw;overflow:auto;overflow-anchor:none}p{margin:0;height:100%}</style>' +
      '<main><div id="thread" role="feed"><div id="rows">' + body + '</div></div></main>',
    }));
    await page.goto(url(id));
    const rail = page.getByRole('listbox', { name: '提问导航' });
    await expect(rail.getByRole('option').first()).toHaveAttribute('aria-setsize', '1000', { timeout: 15_000 });
    body = '';
    await page.addInitScript(({ rows, offsets, reverse }) => {
      document.addEventListener('DOMContentLoaded', () => {
        const feed = document.querySelector<HTMLElement>('#thread')!;
        const layer = document.querySelector<HTMLElement>('#rows')!;
        if (reverse) {
          feed.style.display = 'flex';
          feed.style.flexDirection = 'column-reverse';
          layer.style.flex = 'none';
        }
        let windowKey = '';
        function render() {
          const y = feed.scrollTop + (reverse ? feed.scrollHeight - feed.clientHeight : 0);
          const first = Math.max(0, offsets.findIndex(x => x > y - 120) - 1);
          const next = offsets.findIndex(x => x >= y + feed.clientHeight + 120);
          const end = next < 0 ? rows.length : next;
          const key = first + '-' + end;
          if (key === windowKey) return;
          windowKey = key;
          const spacer = (px: number) => '<div style="height:' + px + 'px"></div>';
          layer.innerHTML = spacer(offsets[first]!) + rows.slice(first, end).join('') + spacer(offsets.at(-1)! - offsets[end]!);
        }
        render();
        feed.scrollTop = reverse ? 0 : feed.scrollHeight;
        render();
        let timer: number;
        feed.addEventListener('scroll', () => {
          clearTimeout(timer);
          timer = window.setTimeout(render, 110);
        });
      }, { once: true });
    }, { rows, offsets, reverse });
    await page.reload();
    await expect(rail.getByRole('option').first()).toHaveAttribute('aria-setsize', '1000');
    await page.locator('#thread').evaluate((feed, { reverse, middle }) => {
      feed.scrollTop = middle - (reverse ? feed.scrollHeight - feed.clientHeight : 0);
    }, { reverse, middle: offsets[124]! + 25_000 });
    await expect(page.locator('#thread article')).toHaveCount(1);
    await expect(page.locator('[data-message-id="m124"]')).toBeInViewport();
    await expect(page.locator('[data-message-id="m125"]')).toHaveCount(0);

    for (const n of [126, 857, 1, 1000]) {
      await rail.evaluate((el, position) => {
        const pitch = parseFloat(getComputedStyle(el).getPropertyValue('--pitch'));
        el.scrollTop = (position - 1) * pitch;
      }, n);
      await rail.getByRole('option', { name: '提问 ' + n + '，继续', exact: true }).click();
      const target = page.locator('[data-message-id="m' + (n - 1) + '"]');
      await expect(target).toBeInViewport({ timeout: 8_000 });
      expect(await page.locator('#thread article').count()).toBeLessThanOrEqual(14);
    }
    // A disjoint remount on a fresh page must not end the live capture subscription.
    await page.locator('[data-message-id="m999"]').evaluate(el => { el.textContent = '更新后的提问'; });
    await expect(rail.getByRole('option', { name: '提问 1000，更新后的提问' })).toBeVisible();
  });
}
