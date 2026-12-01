import { resolve } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { build } from 'esbuild';
import type { Page } from '@playwright/test';
import { expect, test } from '../support/extension';
import type {} from './fixture';

let bundle: string;
test.beforeAll(async () => {
  const output = await build({
    entryPoints: [resolve('tests/ui-rail/fixture.ts')], bundle: true, write: false, format: 'iife', target: 'es2022',
  });
  bundle = output.outputFiles[0]!.text;
});

async function start(page: Page, count: number, mixed = false, legacy = false) {
  await page.route('https://turnmap.example/**', (route) => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>TurnMap fixture</title><style>body{margin:0;background:#fafbfc;color:#434b56;font:14px/1.6 system-ui} :root.dark body{background:#1d2228;color:#dbe2e9} article{padding:12px;box-sizing:border-box}</style><body></body>',
  }));
  await page.goto('https://turnmap.example/fixture');
  await page.addScriptTag({ content: bundle });
  await page.evaluate(([n, m, old]) => { window.railFixture = window.startRailFixture(n, m, old); }, [count, mixed, legacy] as const);
}
const option = (page: Page, ordinal: number) => page.locator('[role="option"][aria-posinset="' + ordinal + '"]');
const ticks = (page: Page) => page.getByRole('option');
const tip = (page: Page) => page.getByRole('tooltip');
const list = (page: Page) => page.getByRole('listbox', { name: '提问导航' });

for (const count of [10, 100, 500, 1000]) {
  test(count + ' questions are individually reachable with a bounded DOM', async ({ page }, info) => {
    await start(page, count);
    await expect(ticks(page).first()).toHaveAttribute('aria-setsize', String(count));
    await expect(list(page).locator('[aria-current="location"]')).toHaveCount(1);
    // Sweep the actual native scrollbar and count distinct options, including both ends.
    const sweep = await list(page).evaluate(async (node) => {
      const seen = new Set<number>();
      let peak = 0;
      // Exercise partially clipped rows as well as integer row boundaries.
      const step = Math.max(1, Math.floor(node.clientHeight * 0.8) - 1);
      const end = node.scrollHeight - node.clientHeight;
      for (let offset = 0; offset < end + step; offset += step) {
        node.scrollTop = Math.min(offset, end);
        node.dispatchEvent(new Event('scroll'));
        await new Promise<void>((done) => requestAnimationFrame(() => done()));
        const rows = node.querySelectorAll('[role="option"]');
        peak = Math.max(peak, rows.length);
        for (const row of rows) seen.add(Number(row.getAttribute('aria-posinset')));
      }
      return { positions: [...seen].sort((a, b) => a - b), peak };
    });
    expect(sweep.positions).toEqual(Array.from({ length: count }, (_, i) => i + 1));
    expect(sweep.peak).toBeLessThanOrEqual(25);
    const counts = info.outputPath('tick-counts.json');
    await writeFile(counts, JSON.stringify({ logical: sweep.positions.length, maxMounted: sweep.peak }));
    await info.attach('tick-counts', { path: counts, contentType: 'application/json' });

    const index = Math.floor(count / 2);
    await page.evaluate((i) => window.railFixture.readAt(i), index);
    await expect(option(page, index + 1)).toHaveAttribute('aria-current', 'location');
    await expect(option(page, index + 1)).toBeInViewport({ ratio: 0.95 });
    const next = option(page, index + 2);
    await next.hover();
    await expect(tip(page)).toContainText('提问 ' + (index + 2) + ' / ' + count);
    await expect(tip(page)).toContainText('#' + (index + 2));
    await next.click();
    await expect.poll(() => page.evaluate(() => window.railFixture.calls.at(-1))).toEqual({
      conversationId: 'rail-fixture', messageId: 'msg-' + (index + 1),
    });
    await expect(next).toHaveAttribute('aria-current', 'location');
  });

  test(count + ' mixed messages produce only user ticks and track reading inside answers', async ({ page }) => {
    await start(page, count, true);
    await expect(ticks(page).first()).toHaveAttribute('aria-setsize', String(count / 2));
    const assistant = 2 * Math.floor(count / 4) + 1;
    await page.evaluate((i) => window.railFixture.readAt(i, 140), assistant);
    await expect(option(page, Math.floor(assistant / 2) + 1)).toHaveAttribute('aria-current', 'location');
    await expect(page.getByRole('option', { name: /这是一段测试用的回答/ })).toHaveCount(0);
    const question = option(page, Math.floor(assistant / 2) + 1);
    await question.hover();
    await expect(tip(page)).toContainText('#' + assistant);
    await question.click();
    await expect.poll(() => page.evaluate(() => window.railFixture.calls.at(-1)?.messageId)).toBe('msg-' + (assistant - 1));
  });
}

test('keyboard exploration, confirmed navigation, side switching and hide/restore', async ({ page }) => {
  await start(page, 1000);
  const viewport = list(page);
  await viewport.focus();
  await viewport.press('End');
  await expect(option(page, 1000)).toBeInViewport({ ratio: 0.95 });
  await expect(viewport).toHaveAttribute('aria-activedescendant', /-option-999$/);
  await expect(tip(page)).toContainText('1000 / 1000');
  expect(await page.evaluate(() => window.railFixture.calls)).toEqual([]);
  await viewport.press('Enter');
  await expect(option(page, 1000)).toHaveAttribute('aria-current', 'location');
  await viewport.press('Home');
  await viewport.press('ArrowDown');
  await expect(tip(page)).toContainText('提问 2 /');
  await viewport.press('PageDown');
  await viewport.press('PageUp');
  await expect(viewport).toHaveAttribute('aria-activedescendant', /-option-1$/);
  await viewport.press('Escape');
  await expect(tip(page)).toBeHidden();
  await viewport.press('Space');
  await expect.poll(() => page.evaluate(() => window.railFixture.calls.at(-1)?.messageId)).toBe('msg-1');
  await viewport.press('Tab');
  const side = page.getByRole('button', { name: '移到左侧' });
  await expect(side).toBeFocused();
  await side.press('Enter');
  expect((await viewport.boundingBox())!.x).toBeLessThan(20);
  await page.getByRole('button', { name: '隐藏提问刻度' }).click();
  await expect(viewport).toBeHidden();
  const restore = page.getByRole('button', { name: '显示提问刻度' });
  await expect(restore).toBeFocused();
  await restore.press('Enter');
  await expect(viewport).toBeFocused();
  expect(await page.evaluate(() => window.railFixture.preferences.map((p) => [p.side, p.hidden]))).toEqual([
    ['left', false], ['left', true], ['left', false],
  ]);
});

test('preview stays inside a narrow viewport on both sides and follows the page theme', async ({ page }, info) => {
  await page.setViewportSize({ width: 340, height: 490 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await start(page, 10);
  const tick = option(page, 4);
  await tick.hover();
  await expect(tip(page)).toBeVisible();
  const right = (await tick.boundingBox())!;
  const light = (await tip(page).boundingBox())!;
  expect(light.x).toBeGreaterThanOrEqual(8);
  expect(light.x + light.width).toBeLessThanOrEqual(right.x);
  const lightColor = await tip(page).evaluate((el) => getComputedStyle(el).backgroundColor);
  const lightPath = info.outputPath('rail-light-right.png');
  await page.screenshot({ path: lightPath });
  await info.attach('rail-light-right', { path: lightPath, contentType: 'image/png' });
  await tip(page).hover();
  // Cross the dismissal grace period while the pointer stays on the card.
  await page.evaluate(() => new Promise<void>((done) => setTimeout(done, 180)));
  await expect(tip(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tip(page)).toBeHidden();

  await page.evaluate(() => {
    document.documentElement.classList.add('dark');
    window.railFixture.setPreferences({ side: 'left' });
  });
  await tick.hover();
  await expect(tip(page)).toBeVisible();
  const left = (await tick.boundingBox())!;
  const dark = (await tip(page).boundingBox())!;
  expect(dark.x).toBeGreaterThanOrEqual(left.x + left.width);
  expect(dark.x + dark.width).toBeLessThanOrEqual(332);
  expect(dark.y).toBeGreaterThanOrEqual(8);
  expect(dark.y + dark.height).toBeLessThanOrEqual(482);
  expect(await tip(page).evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(lightColor);
  expect(await tick.evaluate((el) => getComputedStyle(el, '::before').transitionDuration)).toBe('0s');
  const darkPath = info.outputPath('rail-dark-left.png');
  await page.screenshot({ path: darkPath });
  await info.attach('rail-dark-left', { path: darkPath, contentType: 'image/png' });
});

test('failed and superseded requests preserve the reading position, abort releases the subscription', async ({ page }) => {
  await start(page, 100);
  await page.evaluate(() => window.railFixture.readAt(50));
  await expect(option(page, 51)).toHaveAttribute('aria-current', 'location');
  await page.evaluate(() => window.railFixture.mode('hold'));
  await option(page, 52).click();
  await page.evaluate(() => window.railFixture.mode('missing'));
  await option(page, 53).click();
  await expect(page.getByRole('status')).toContainText('此提问尚未显示');
  await page.evaluate(() => window.railFixture.release());
  await expect(option(page, 51)).toHaveAttribute('aria-current', 'location');
  await page.evaluate(() => window.railFixture.abort());
  await expect(list(page)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.railFixture.closed())).toBe(true);
});

test('index revisions keep message identity, render preview text safely and isolate conversations', async ({ page }) => {
  await start(page, 10);
  await page.evaluate(() => window.railFixture.readAt(4));
  await expect(option(page, 5)).toHaveAttribute('aria-current', 'location');
  await page.evaluate(() => {
    const f = window.railFixture;
    const first = { ...f.messages[0]!, messageId: 'old', preview: '<img src=x onerror=alert(1)>' };
    f.publish([first, ...f.messages]);
  });
  await expect(option(page, 6)).toHaveAttribute('aria-current', 'location');
  await option(page, 1).hover();
  await expect(tip(page)).toContainText('<img src=x onerror=alert(1)>');
  await expect(tip(page).locator('img')).toHaveCount(0);
  await page.evaluate(() => window.railFixture.publish([], 'wrong-conversation'));
  await expect(ticks(page).first()).toHaveAttribute('aria-setsize', '11');
  await page.evaluate(() => window.railFixture.publish(window.railFixture.messages, 'rail-fixture', 1));
  await expect(ticks(page).first()).toHaveAttribute('aria-setsize', '11');
  await page.evaluate(() => window.railFixture.publish([]));
  await expect(list(page)).toBeHidden();
  await expect(tip(page)).toBeHidden();
});

test('reading before indexing, headings, unknown targets and shared-stream clearing', async ({ page }) => {
  await start(page, 10, true);
  const current = list(page).locator('[aria-current="location"]');
  await page.evaluate(() => window.railFixture.reportReading({ conversationId: 'rail-fixture', messageId: 'later', headingId: 'section' }));
  await expect(current).toHaveCount(0);
  await page.evaluate(() => {
    const f = window.railFixture;
    f.publish([...f.messages, { ...f.messages[1]!, messageId: 'later' }]);
  });
  await expect(option(page, 5)).toHaveAttribute('aria-current', 'location');
  await page.evaluate(() => window.railFixture.reportReading({ conversationId: 'another', messageId: 'msg-0' }));
  await expect(option(page, 5)).toHaveAttribute('aria-current', 'location');
  await page.evaluate(() => window.railFixture.mode('stationary'));
  await option(page, 1).click();
  await expect.poll(() => page.evaluate(() => window.railFixture.calls.length)).toBe(1);
  await expect(option(page, 5)).toHaveAttribute('aria-current', 'location');
  await page.evaluate(() => window.railFixture.reportReading(null));
  await expect(current).toHaveCount(0);
});

test('an older navigation provider can locate without guessing an active question', async ({ page }) => {
  await start(page, 10, false, true);
  await option(page, 3).click();
  await expect.poll(() => page.evaluate(() => window.railFixture.calls.at(-1)?.messageId)).toBe('msg-2');
  await expect(list(page).locator('[aria-current]')).toHaveCount(0);
});

test('quiet, hovered and reading ticks remain visually distinct while page controls stay usable', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
  await start(page, 10);
  await page.evaluate(() => {
    window.railFixture.readAt(4);
    const action = document.createElement('button');
    action.textContent = '页面操作';
    action.style.cssText = 'position:fixed;top:6px;right:4px';
    action.onclick = () => action.setAttribute('aria-pressed', 'true');
    const composer = document.createElement('input');
    composer.setAttribute('aria-label', '页面输入');
    composer.style.cssText = 'position:fixed;bottom:8px;right:4px';
    document.body.prepend(action, composer);
  });
  const reading = option(page, 5);
  const idle = option(page, 3);
  await expect(reading).toHaveAttribute('aria-current', 'location');
  const rest = await idle.evaluate((e) => parseFloat(getComputedStyle(e, '::before').width));
  await idle.hover();
  const hover = await idle.evaluate((e) => parseFloat(getComputedStyle(e, '::before').width));
  const selected = await reading.evaluate((e) => parseFloat(getComputedStyle(e, '::before').width));
  expect(rest).toBeLessThan(hover);
  expect(hover).toBeLessThan(selected);
  await page.getByRole('button', { name: '页面操作' }).click();
  await expect(page.getByRole('button', { name: '页面操作' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('textbox', { name: '页面输入' }).fill('可正常输入');
  await expect(page.getByRole('textbox')).toHaveValue('可正常输入');
});
