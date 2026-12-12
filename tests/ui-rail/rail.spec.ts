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

async function start(page: Page, count: number, mixed = false, legacy = false, nativeLinks = false) {
  await page.route('https://turnmap.example/**', (route) => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>TurnMap fixture</title><style>body{margin:0;background:#fafbfc;color:#434b56;font:14px/1.6 system-ui} :root.dark body{background:#1d2228;color:#dbe2e9} article{padding:12px;box-sizing:border-box}</style><body></body>',
  }));
  await page.goto('https://turnmap.example/fixture');
  await page.addScriptTag({ content: bundle });
  await page.evaluate(([n, m, old, links]) => { window.railFixture = window.startRailFixture(n, m, old, links); },
    [count, mixed, legacy, nativeLinks] as const);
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

test('keeps recent ticks in view on approach and follows new prompts only while pinned to the end', async ({ page }) => {
  await start(page, 100);
  const rail = list(page);
  await page.evaluate(() => window.railFixture.readAt(94));
  await expect(option(page, 95)).toHaveAttribute('aria-current', 'location');
  await expect(option(page, 100)).toBeInViewport({ ratio: 0.95 });
  await page.evaluate(() => {
    const f = window.railFixture;
    f.publish([...f.messages, { ...f.messages[0]!, messageId: 'later' }]);
  });
  await expect(option(page, 101)).toBeInViewport({ ratio: 0.95 });
  await rail.evaluate(el => { el.scrollTop = 180; });
  await expect(option(page, 11)).toBeInViewport({ ratio: 0.95 });
  await page.evaluate(() => {
    const f = window.railFixture;
    f.publish([...f.messages, { ...f.messages[0]!, messageId: 'later' }, { ...f.messages[1]!, messageId: 'latest' }]);
  });
  await expect(option(page, 11)).toHaveAttribute('aria-setsize', '102');
  expect(await rail.evaluate(el => el.scrollTop)).toBe(180);
});

test('keeps the clicked tick still while an unsettled jump visits temporary windows', async ({ page }) => {
  await start(page, 1000);
  await page.evaluate(() => window.railFixture.mode('hold'));
  await list(page).press('End');
  await option(page, 1000).click();
  const positions = await list(page).evaluate(async rail => {
    const positions = [rail.scrollTop];
    const f = window.railFixture;
    for (const i of [240, 740, 999]) {
      f.reportReading({ conversationId: 'rail-fixture', messageId: 'msg-' + i });
      await new Promise(resolve => requestAnimationFrame(resolve));
      positions.push(rail.scrollTop);
    }
    f.release();
    return positions;
  });
  expect(new Set(positions).size).toBe(1);
  await expect(option(page, 1000)).toHaveAttribute('aria-current', 'location');
  await page.evaluate(() => window.railFixture.readAt(10));
  await expect(option(page, 11)).toHaveAttribute('aria-current', 'location');
});

test('does not pull the rail back when the reader is already choosing the next tick', async ({ page }) => {
  await start(page, 1000);
  await page.evaluate(() => window.railFixture.mode('hold'));
  await list(page).press('End');
  await option(page, 1000).click();
  const position = await list(page).evaluate(async rail => {
    const f = window.railFixture;
    f.reportReading({ conversationId: 'rail-fixture', messageId: 'msg-999' });
    await new Promise(resolve => requestAnimationFrame(resolve));
    rail.scrollTop = 0;
    f.release();
    await new Promise(resolve => requestAnimationFrame(resolve));
    return rail.scrollTop;
  });
  expect(position).toBe(0);
  await expect(option(page, 1)).toBeInViewport({ ratio: 1 });
});

test('a late reading observation cannot replace the keyboard selection before activation', async ({ page }) => {
  await start(page, 1000);
  await page.evaluate(() => {
    window.railFixture.setPreferences({ previewEnabled: false });
    window.railFixture.readAt(970);
  });
  await expect(option(page, 971)).toHaveAttribute('aria-current', 'location');
  await list(page).press('Home');
  await expect(option(page, 1)).toHaveAttribute('data-focus', '');
  await page.evaluate(async () => {
    window.railFixture.reportReading({ conversationId: 'rail-fixture', messageId: 'msg-985' });
    await new Promise(resolve => requestAnimationFrame(resolve));
  });
  await list(page).press('Enter');
  expect(await page.evaluate(() => window.railFixture.calls.at(-1)?.messageId)).toBe('msg-0');
  // At the top scroll limit, other short rows also fit above the reading line.
  await expect(page.locator('main article').first()).toBeInViewport({ ratio: 1 });
});

test('a directory update between pointer down and click cannot substitute the neighboring message', async ({ page }) => {
  await start(page, 10, false, false, true);
  await option(page, 4).hover();
  await page.mouse.down();
  try {
    await page.evaluate(() => {
      const f = window.railFixture;
      f.publish([{ ...f.messages[0]!, messageId: 'earlier' }, ...f.messages]);
    });
    await expect(option(page, 4)).toHaveAttribute('href', /#msg-2$/);
  } finally {
    await page.mouse.up();
  }
  expect(await page.evaluate(() => window.railFixture.calls.at(-1)?.messageId)).toBe('msg-3');
});

test('retains keyboard navigation and applies side and visibility from settings', async ({ page }) => {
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
  await page.evaluate(() => window.railFixture.readAt(120));
  await expect(option(page, 121)).toHaveAttribute('aria-current', 'location');
  const buttons = page.locator('.tm-rail-layer button');
  await expect(buttons).toHaveCount(0);
  await page.evaluate(() => window.railFixture.setPreferences({ side: 'left' }));
  expect((await viewport.boundingBox())!.x).toBeLessThan(20);
  await page.evaluate(() => window.railFixture.setPreferences({ hidden: true }));
  await expect(viewport).toBeHidden();
  await expect(page.getByRole('navigation', { name: '对话提问' })).toHaveCount(0);
  await expect(tip(page)).toBeHidden();
  await expect(buttons).toHaveCount(0);
  await page.evaluate(() => window.railFixture.reportReading({ conversationId: 'rail-fixture', messageId: 'msg-721' }));
  await page.evaluate(() => window.railFixture.setPreferences({ hidden: false, messageRole: 'user', density: 'comfortable' }));
  await expect(viewport).toBeVisible();
  await expect(option(page, 722)).toHaveAttribute('aria-current', 'location');
  await expect(option(page, 722)).toBeInViewport({ ratio: 0.99 });
});

test('density changes the measured pitch, virtualized window and keyboard page size', async ({ page }) => {
  await start(page, 1000);
  const viewport = list(page);
  await viewport.focus();
  const heights: number[] = [];
  for (const density of ['compact', 'standard', 'comfortable'] as const) {
    await page.evaluate(value => window.railFixture.setPreferences({ density: value }), density);
    await viewport.press('Home');
    const pitch = (await option(page, 1).boundingBox())!.height;
    const pageRows = Math.floor(await viewport.evaluate(el => el.clientHeight) / pitch);
    heights.push(pitch);
    expect(await ticks(page).count()).toBeLessThanOrEqual(pageRows + 5);
    await viewport.press('PageDown');
    await expect(viewport).toHaveAttribute('aria-activedescendant', new RegExp('-option-' + pageRows + '$'));
    await expect(option(page, pageRows + 1)).toBeInViewport({ ratio: 0.99 });
    await viewport.press('End');
    await expect(option(page, 1000)).toBeInViewport({ ratio: 0.99 });
  }
  expect(heights[0]).toBeLessThan(heights[1]!);
  expect(heights[1]).toBeLessThan(heights[2]!);
});

test('assistant filtering uses answer targets and updates the visible preview from settings', async ({ page }) => {
  await start(page, 10, true);
  const long = '🧪'.repeat(119) + '尾';
  await page.evaluate(text => {
    const f = window.railFixture;
    f.publish(f.messages.map(m => m.messageId === 'msg-1' ? { ...m, preview: text } : m));
    f.setPreferences({ messageRole: 'assistant', previewLength: 'short' });
  }, long);
  const answers = page.getByRole('listbox', { name: 'AI 回答导航' });
  const first = answers.getByRole('option', { name: /^AI 回答 1，🧪/ });
  await expect(first).toHaveAttribute('aria-setsize', '5');
  await page.evaluate(() => window.railFixture.reportReading({ conversationId: 'rail-fixture', messageId: 'msg-1', headingId: 'part' }));
  await expect(first).toHaveAttribute('aria-current', 'location');
  await first.hover();
  const text = tip(page).locator('.tm-rail-preview-text');
  await expect(tip(page)).toContainText('AI 回答 1 / 5');
  await expect(text).toHaveText('🧪'.repeat(35) + '…');
  await page.evaluate(() => window.railFixture.setPreferences({ previewLength: 'standard' }));
  await expect(text).toHaveText('🧪'.repeat(79) + '…');
  await page.evaluate(() => window.railFixture.setPreferences({ previewLength: 'long' }));
  await expect(text).toHaveText(long);
  await page.evaluate(() => window.railFixture.setPreferences({ previewEnabled: false }));
  await expect(tip(page)).toBeHidden();
  await expect(first).not.toHaveAttribute('aria-describedby', /./);
  await answers.focus();
  await answers.press('ArrowDown');
  await expect(tip(page)).toBeHidden();
  await first.click();
  await expect.poll(() => page.evaluate(() => window.railFixture.calls.at(-1)?.messageId)).toBe('msg-1');
  await page.evaluate(() => window.railFixture.setPreferences({ messageRole: 'user', previewEnabled: true }));
  await expect(list(page).getByRole('option').first()).toHaveAccessibleName(/^提问 1，/);
  await expect(option(page, 1)).toHaveAttribute('aria-current', 'location');
  await option(page, 2).hover();
  await expect(tip(page)).toContainText('提问 2 / 5');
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
  const darkColor = await tip(page).evaluate(el => getComputedStyle(el).backgroundColor);
  await page.evaluate(() => window.railFixture.setPreferences({ theme: 'light' }));
  await expect(tip(page)).toHaveCSS('background-color', lightColor);
  await page.evaluate(() => {
    document.documentElement.classList.replace('dark', 'light');
    window.railFixture.setPreferences({ theme: 'dark' });
  });
  await expect(tip(page)).toHaveCSS('background-color', darkColor);
});

test('compact touch targets stay tappable on a narrow screen without opening a hover card', async ({ page, context }) => {
  const devtools = await context.newCDPSession(page);
  try {
    await devtools.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await page.setViewportSize({ width: 320, height: 568 });
    await start(page, 10, true);
    await page.evaluate(() => window.railFixture.setPreferences({ density: 'compact', side: 'left', messageRole: 'assistant' }));
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
    const answer = page.getByRole('option', { name: /^AI 回答 2，/ });
    const box = (await answer.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(24);
    await devtools.send('Input.dispatchTouchEvent', {
      type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
    });
    await devtools.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(() => page.evaluate(() => window.railFixture.calls.at(-1)?.messageId)).toBe('msg-3');
    await expect(tip(page)).toBeHidden();
    await expect(page.locator('.tm-rail-layer button')).toHaveCount(0);
  } finally {
    await devtools.detach();
  }
});

test('failed and superseded requests preserve the reading position, abort releases the subscription', async ({ page }) => {
  await start(page, 100);
  await page.evaluate(() => window.railFixture.readAt(50));
  await expect(option(page, 51)).toHaveAttribute('aria-current', 'location');
  await page.evaluate(() => window.railFixture.mode('hold'));
  await option(page, 52).click();
  await expect(page.getByRole('status')).toContainText('正在定位');
  await page.evaluate(() => window.railFixture.mode('missing'));
  await option(page, 53).click();
  await expect(page.getByRole('status')).toContainText('此提问尚未显示');
  await expect(page.getByRole('status')).toContainText('分支');
  await page.evaluate(() => window.railFixture.release());
  await expect(option(page, 51)).toHaveAttribute('aria-current', 'location');
  await page.evaluate(() => window.railFixture.abort());
  await expect(list(page)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.railFixture.closed())).toBe(true);
});

test('branch removal cancels the exact locate and native progress while preserving the same target across reorder', async ({ page }) => {
  await start(page, 6, false, false, true);
  const status = page.getByRole('status');
  await page.evaluate(() => window.railFixture.mode('hold'));
  await option(page, 3).click();
  await expect(status).toHaveText('正在由 ChatGPT 定位提问…');
  await page.evaluate(() => {
    const f = window.railFixture;
    f.publish([f.messages[0]!, f.messages[2]!, f.messages[4]!]);
  });
  await expect(option(page, 2)).toHaveAttribute('href', /#msg-2$/);
  await expect(status).toHaveText('正在由 ChatGPT 定位提问…');
  expect(await page.evaluate(() => window.railFixture.wasAborted(0))).toBe(false);
  await page.evaluate(() => {
    const f = window.railFixture;
    f.publish([f.messages[0]!, f.messages[4]!, f.messages[5]!]);
  });
  await expect(option(page, 2)).toHaveAttribute('href', /#msg-4$/);
  expect(await page.evaluate(() => window.railFixture.wasAborted(0))).toBe(true);
  await expect(status).toBeEmpty();
  await expect(page.locator('.tm-rail-layer a[href$="#msg-2"]')).toHaveCount(0);
  await page.evaluate(() => {
    const f = window.railFixture;
    f.publish(f.messages); f.mode('missing');
  });
  await option(page, 5).click();
  const fallback = status.getByRole('link');
  await expect(fallback).toHaveAttribute('href', /#msg-4$/);
  await page.evaluate(async () => { window.railFixture.release(true); await new Promise(requestAnimationFrame); });
  await expect(fallback).toHaveAttribute('href', /#msg-4$/);
});

test('a removed target releases its fallback link, hover preview and keyboard activation', async ({ page }) => {
  await start(page, 6, false, false, true);
  await page.evaluate(() => window.railFixture.mode('missing'));
  const viewport = list(page);
  await viewport.focus(); await viewport.press('End'); await viewport.press('Enter');
  const fallback = page.getByRole('status').getByRole('link');
  await expect(fallback).toHaveAttribute('href', /#msg-5$/);
  await fallback.focus();
  const box = (await option(page, 6).boundingBox())!;
  const pointer = { clientX: Math.floor(box.x + box.width / 2), clientY: Math.floor(box.y + box.height / 2),
    pointerId: 1, pointerType: 'mouse' };
  await page.mouse.move(pointer.clientX, pointer.clientY);
  await expect(tip(page)).toContainText('#6');
  await page.evaluate(() => {
    const f = window.railFixture;
    // Same length and ordinal; the physical row now represents another branch's target.
    f.publish([...f.messages.slice(0, 5), { ...f.messages[5]!, messageId: 'replacement', preview: '新分支' }]);
  });
  await expect(option(page, 6)).toHaveAttribute('href', /#replacement$/);
  await expect(page.getByRole('status')).toBeEmpty();
  await expect(viewport).toBeFocused();
  await expect(viewport).not.toHaveAttribute('aria-activedescendant', /.+/);
  // Chromium may run another hit test at the stationary pointer after the focused notice disappears.
  await option(page, 6).dispatchEvent('pointerover', pointer);
  await option(page, 6).dispatchEvent('pointermove', pointer);
  await expect(viewport.locator('[data-focus], [aria-describedby]')).toHaveCount(0);
  await expect(tip(page)).toBeHidden();
  await expect(page.locator('[role="tooltip"]')).toBeEmpty();
  await page.keyboard.press('Enter'); await page.keyboard.press('Space');
  expect(await page.evaluate(() => window.railFixture.calls.map(ref => ref.messageId))).toEqual(['msg-5']);
  await page.mouse.move(pointer.clientX + 2, pointer.clientY);
  await expect(tip(page)).toContainText('新分支');
  await page.keyboard.press('End'); await page.keyboard.press('Enter');
  await expect(fallback).toHaveAttribute('href', /#replacement$/);
});

test('a focused native row keeps its message through ordinal changes, while removed reading locations require a new observation', async ({ page }) => {
  await start(page, 5, false, false, true);
  const viewport = list(page);
  await option(page, 3).focus();
  await page.evaluate(() => {
    const f = window.railFixture;
    f.mode('stationary');
    f.publish([f.messages[2]!, f.messages[0]!, f.messages[1]!]);
  });
  await expect(viewport).toBeFocused();
  await expect(viewport).toHaveAttribute('aria-activedescendant', /-option-0$/);
  await expect(option(page, 1)).toHaveAttribute('href', /#msg-2$/);
  await page.keyboard.press('Home');
  await expect(tip(page)).toContainText('提问 1 / 3');
  await page.evaluate(() => {
    const f = window.railFixture;
    f.publish([f.messages[0]!, f.messages[2]!, f.messages[1]!]);
  });
  await expect(tip(page)).toContainText('提问 2 / 3');
  await expect(tip(page)).toContainText('#3');
  await page.keyboard.press('Enter');
  expect(await page.evaluate(() => window.railFixture.calls.at(-1)?.messageId)).toBe('msg-2');
  await page.evaluate(() => window.railFixture.reportReading({ conversationId: 'rail-fixture', messageId: 'msg-2' }));
  await expect(option(page, 2)).toHaveAttribute('aria-current', 'location');
  await page.evaluate(() => window.railFixture.publish([window.railFixture.messages[0]!]));
  await expect(viewport.locator('[aria-current]')).toHaveCount(0);
  await page.evaluate(() => window.railFixture.publish(window.railFixture.messages));
  await expect(option(page, 3)).toBeVisible();
  await expect(viewport.locator('[aria-current]')).toHaveCount(0);
  await page.evaluate(() => window.railFixture.reportReading({ conversationId: 'rail-fixture', messageId: 'msg-2' }));
  await expect(option(page, 3)).toHaveAttribute('aria-current', 'location');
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
  await page.evaluate(() => window.railFixture.publish(null));
  await expect(list(page)).toBeHidden();
  await expect(tip(page)).toBeHidden();
  await page.evaluate(() => window.railFixture.publish(window.railFixture.messages, 'rail-fixture', 1));
  await expect(ticks(page).first()).toHaveAttribute('aria-setsize', '10');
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
