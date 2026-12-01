import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { expect, test } from '../support/extension';

declare global {
  interface Window {
    TurnMapPanelDataQA: { mount(name: string, seed: boolean): Promise<void>; unmount(): void };
  }
}

// Use the normal source after integration, or the data owner's checkout during parallel development.
const dataEntry = resolve(process.env.TURNMAP_QA_DATA_ROOT ?? '.', 'src/background/database/index.ts');
test.skip(!existsSync(dataEntry), 'Run with the integrated data module or set TURNMAP_QA_DATA_ROOT to its Worktree.');

test('uses B’s real SearchService and recovers a committed bookmark after reopening native IndexedDB', async ({ page }) => {
  const bundle = await build({ entryPoints: [resolve('tests/ui-panel/data-harness.mjs')], bundle: true,
    write: false, format: 'iife', globalName: 'TurnMapPanelDataQA', alias: { 'turnmap-qa-data': dataEntry } });
  const name = 'turnmap-panel-qa-' + randomUUID();
  await page.route('https://turnmap-panel-data.example/**', route => route.fulfill({
    contentType: 'text/html', body: '<meta charset="utf-8"><div id="qa-host"></div>',
  }));
  await page.goto('https://turnmap-panel-data.example/');
  await page.addScriptTag({ content: bundle.outputFiles[0]!.text });
  try {
    await page.evaluate(name => window.TurnMapPanelDataQA.mount(name, true), name);
    await page.getByRole('button', { name: '打开对话导航' }).click();
    await page.getByRole('searchbox', { name: '搜索对话' }).fill('回滚开关');
    await expect(page.locator('mark')).toHaveText('回滚开关');
    await expect(page.getByRole('button', { name: '定位到搜索结果 AI · 第 2 条' })).toContainText('审计记录');
    await page.getByRole('tab', { name: '目录' }).click();
    await page.getByRole('button', { name: '收藏 发布前检查什么？', exact: true }).click();
    await expect(page.getByRole('button', { name: '取消收藏 发布前检查什么？', exact: true })).toBeVisible();
    await page.getByRole('tab', { name: '收藏' }).click();
    await page.getByRole('button', { name: '编辑收藏 发布前检查什么？' }).click();
    await page.getByLabel('备注', { exact: true }).fill('等待验收');
    await page.getByRole('button', { name: '保存收藏' }).click();
    await expect(page.locator('.tm-note')).toHaveText('等待验收');
    await page.evaluate(async name => {
      window.TurnMapPanelDataQA.unmount();
      await window.TurnMapPanelDataQA.mount(name, false);
    }, name);
    await page.getByRole('button', { name: '打开对话导航' }).click();
    await page.getByRole('tab', { name: '收藏' }).click();
    await expect(page.locator('.tm-note')).toHaveText('等待验收');
  } finally {
    await page.evaluate(name => {
      window.TurnMapPanelDataQA.unmount();
      return new Promise<void>((done, fail) => {
        const request = indexedDB.deleteDatabase(name);
        request.onsuccess = () => done();
        request.onerror = () => fail(request.error);
      });
    }, name);
  }
});
