import { build } from 'esbuild';
import { expect, test } from '../support/extension';
import type { runNativeChecks } from './native-harness';

test('migrates and resumes 1,000 real IndexedDB messages inside the extension worker', async ({ page, context }) => {
  await page.route('https://chatgpt.com/**', (route) => route.fulfill({ contentType: 'text/html', body: '<main>fixture</main>' }));
  await page.goto('https://chatgpt.com/c/data-fixture');
  await expect(page.locator('turnmap-extension-root')).toHaveCount(1);
  const worker = context.serviceWorkers().find((w) => new URL(w.url()).pathname === '/background.js');
  if (!worker) throw new Error('Missing extension worker');
  const bundle = await build({ entryPoints: ['tests/data/native-harness.ts'], bundle: true, write: false,
    platform: 'browser', format: 'iife', globalName: 'TurnMapNativeChecks', target: 'es2022' });
  const report = await worker.evaluate(bundle.outputFiles[0]!.text + '\nTurnMapNativeChecks.runNativeChecks()') as
    Awaited<ReturnType<typeof runNativeChecks>>;
  expect(report).toMatchObject({ extension: 'TurnMap', protocol: 'chrome-extension:', before: 0, partial: 64,
    loaded: 1000, indexed: 1000, candidates: 1, number: 984, ranges: ['native', 'Ｚebra'] });
  console.info('Chromium IndexedDB QA:', JSON.stringify(report));
});
