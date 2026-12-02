import { expect, test } from '../../support/extension';

test('two real options pages share their committed theme and all sections fit a narrow screen', async ({ page, context }) => {
  const worker = context.serviceWorkers().find(item => item.url().endsWith('/background.js'));
  if (!worker) throw new Error('Missing TurnMap extension worker');
  const url = new URL('options.html', worker.url()).href;
  await page.setViewportSize({ width: 320, height: 568 });
  const other = await context.newPage();
  let original: string | undefined;
  try {
    await page.goto(url + '#section=settings');
    await other.goto(url + '#section=settings');
    const theme = page.getByLabel('主题', { exact: true });
    await expect(theme).toBeEnabled();
    original = await theme.inputValue();
    const next = original === 'dark' ? 'light' : 'dark';
    await theme.selectOption(next);
    await expect(other.getByLabel('主题', { exact: true })).toHaveValue(next);
    await expect(other.locator('html')).toHaveAttribute('data-theme', next);
    for (const section of ['设置', '导出', 'MyPrompts', '数据管理']) {
      await page.getByRole('link', { name: section, exact: true }).click();
      await expect(page.getByRole('heading', { name: section, level: 1, exact: true })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
  } finally {
    if (original !== undefined) {
      const restore = other.getByLabel('主题', { exact: true });
      await restore.selectOption(original);
      await expect(other.locator('html')).toHaveAttribute('data-theme', original);
    }
    await other.close();
  }
});
