import type { Page } from '@playwright/test';
import { expect, test } from '../support/extension';
import { conversationId, openConversation, openHeadings, url } from '../e2e/integration/conversation';

async function openThread(page: Page) {
  const rows = Array.from({ length: 24 }, (_, i) =>
    '<article data-message-author-role="user" data-message-id="q' + i + '">继续</article>' +
    '<section id="a' + i + '"></section>').join('');
  const address = url(conversationId());
  await page.route(address, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body:
    '<!doctype html><style>#a9{height:12px}body{margin:0}#feed{height:360px;width:640px;overflow:auto;overflow-anchor:none}' +
    'article{height:40px}section{min-height:12px}footer{height:500px}</style>' +
    '<main><div id="feed"><div id="turns">' + rows + '<footer></footer></div></div></main>',
  }));
  await page.goto(address);
  const rail = page.getByRole('listbox', { name: '提问导航' });
  await expect(rail.getByRole('option').first()).toHaveAttribute('aria-setsize', '24');
  await rail.press('End');
  return rail;
}

const topOfLastQuestion = (page: Page) =>
  page.locator('[data-message-id="q23"]').evaluate(el => el.getBoundingClientRect().top);

test('keeps the selected last question in place across late answer hydration and a same-ID remount', async ({ page }) => {
  const rail = await openThread(page);
  const last = page.locator('[data-message-id="q23"]');
  await rail.getByRole('option', { name: '提问 24，继续', exact: true }).click();
  await expect(last).toBeInViewport({ ratio: 1 });
  const landing = await topOfLastQuestion(page);

  // The first answer arrives after the original jump has had time to report success.
  await page.locator('#a8').evaluate(async answer => {
    await new Promise(resolve => setTimeout(resolve, 600));
    const body = document.createElement('div');
    body.dataset.messageAuthorRole = 'assistant';
    body.dataset.messageId = 'a8';
    body.style.height = '8000px';
    body.textContent = '分批载入的长回答';
    answer.append(body);
  });
  const drift = async () => Math.abs(await topOfLastQuestion(page) - landing);
  await expect.poll(drift, { message: 'drift after 8,000 px of earlier answers loaded' }).toBeLessThanOrEqual(2);

  // An image, stylesheet or intrinsic layout can resize a sibling with no DOM mutations.
  await page.evaluate(async () => {
    await new Promise(resolve => setTimeout(resolve, 1800));
    (document.styleSheets[0]!.cssRules[0] as CSSStyleRule).style.height = '12012px';
  });
  await expect.poll(drift, { message: 'drift after a late CSS-only resize' }).toBeLessThanOrEqual(2);

  await last.evaluate(async el => {
    const copy = el.cloneNode(true) as HTMLElement;
    el.setAttribute('data-message-id', 'recycled');
    document.getElementById('a12')!.style.height = '6000px';
    await new Promise(resolve => setTimeout(resolve, 240));
    el.replaceWith(copy);
  });
  await expect.poll(drift, { message: 'drift after the exact question remounted' }).toBeLessThanOrEqual(2);

  // A genuine wheel gesture hands scrolling back to the reader, including during the next wave.
  await page.mouse.move(200, 180);
  await page.mouse.wheel(0, -160);
  await expect.poll(drift).toBeGreaterThan(100);
  const feed = page.locator('#feed');
  const manual = await feed.evaluate(el => el.scrollTop);
  await page.locator('#a13').evaluate(el => { el.style.height = '2600px'; });
  await expect(last).not.toBeInViewport();
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 250)));
  expect(await feed.evaluate(el => el.scrollTop)).toBe(manual);
});

test('opens a question taller than the viewport at its beginning', async ({ page }) => {
  const rail = await openThread(page);
  const last = page.locator('[data-message-id="q23"]');
  await last.evaluate(el => {
    el.style.height = '5000px';
    const header = document.createElement('header');
    header.style.cssText = 'position:fixed;top:0;width:640px;height:54px;background:white';
    document.body.append(header);
  });
  await rail.getByRole('option', { name: '提问 24，继续', exact: true }).click();
  await expect.poll(() => topOfLastQuestion(page)).toBeLessThan(180);
  expect(await topOfLastQuestion(page)).toBeGreaterThanOrEqual(54);
});

for (const reverse of [false, true]) {
  test('preserves a bottom-clamped landing as answers grow on both sides, reverse=' + reverse, async ({ page }) => {
    const rail = await openThread(page);
    await page.locator('#feed').evaluate((feed, reverse) => {
      feed.querySelector('footer')!.remove();
      if (reverse) {
        feed.style.display = 'flex';
        feed.style.flexDirection = 'column-reverse';
        feed.firstElementChild!.setAttribute('style', 'flex:none');
      }
    }, reverse);
    await rail.press('End');
    await rail.getByRole('option', { name: '提问 24，继续', exact: true }).click();
    await expect.poll(() => topOfLastQuestion(page)).toBeLessThan(360);
    const landing = await topOfLastQuestion(page);
    expect(landing).toBeGreaterThan(240);
    await page.evaluate(async () => {
      await new Promise(resolve => setTimeout(resolve, 300));
      document.getElementById('a11')!.style.height = '4200px';
      document.getElementById('a23')!.style.height = '2000px';
    });
    await expect.poll(async () => Math.abs(await topOfLastQuestion(page) - landing)).toBeLessThanOrEqual(2);
  });
}

test('keeps the selected duplicate heading after the narrow outline closes automatically', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await openConversation(page, conversationId());
  await (await openHeadings(page)).last().click();
  await expect(page.getByRole('tabpanel')).toBeHidden();
  const heading = page.locator('#feed h3');
  await expect(heading).toBeInViewport({ ratio: 1 });
  const top = () => heading.evaluate(el => el.getBoundingClientRect().top);
  const landing = await top();
  await page.locator('#feed h2 + p').evaluate(el => { el.style.height = '4000px'; });
  await expect.poll(async () => Math.abs(await top() - landing)).toBeLessThanOrEqual(2);
  await expect(page.locator('#feed h2')).not.toBeInViewport();
});

test('recovers an unmounted question that only reappears after scrolling to its new position', async ({ page }) => {
  const rail = await openThread(page);
  const last = page.locator('[data-message-id="q23"]');
  await page.locator('footer').evaluate(el => { el.style.height = '250px'; });
  await rail.getByRole('option', { name: '提问 24，继续', exact: true }).click();
  await expect(last).toBeInViewport({ ratio: 1 });
  const landing = await topOfLastQuestion(page);
  await last.evaluate(async el => {
    await new Promise(resolve => setTimeout(resolve, 300));
    const feed = document.getElementById('feed')!;
    const slot = document.createElement('article');
    el.replaceWith(slot);
    document.getElementById('a7')!.style.height = '14000px';
    feed.addEventListener('scroll', function mount() {
      const r = slot.getBoundingClientRect();
      if (r.top >= feed.getBoundingClientRect().bottom || r.bottom <= feed.getBoundingClientRect().top) return;
      feed.removeEventListener('scroll', mount);
      slot.replaceWith(el.cloneNode(true));
    });
  });
  await expect(last).toBeInViewport({ ratio: 1, timeout: 8000 });
  await expect.poll(async () => Math.abs(await topOfLastQuestion(page) - landing)).toBeLessThanOrEqual(2);
});

test('holds through a delayed host scroll restoration and releases on a conversation change', async ({ page }) => {
  const rail = await openThread(page);
  await rail.getByRole('option', { name: '提问 24，继续', exact: true }).click();
  await expect(page.locator('[data-message-id="q23"]')).toBeInViewport({ ratio: 1 });
  const landing = await topOfLastQuestion(page);
  const feed = page.locator('#feed');
  const beforeHydration = await feed.evaluate(el => el.scrollTop);
  await page.locator('#a6').evaluate(async el => {
    await new Promise(resolve => setTimeout(resolve, 300));
    el.style.height = '9000px';
  });
  const drift = async () => Math.abs(await topOfLastQuestion(page) - landing);
  await expect.poll(drift).toBeLessThanOrEqual(2);
  await feed.evaluate((el, stale) => { el.scrollTop = stale; }, beforeHydration);
  await expect.poll(drift, { message: 'host replayed its stale pre-hydration offset' }).toBeLessThanOrEqual(2);

  await page.evaluate(() => {
    history.pushState({}, '', '/c/different-thread');
    document.getElementById('a10')!.style.height = '7000px';
  });
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 250)));
  expect(await drift()).toBeGreaterThan(6000);
});
