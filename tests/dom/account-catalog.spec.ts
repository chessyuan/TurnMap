import { build } from 'esbuild';
import type { HistoryCatalog, Result } from '../../src/shared';
import { expect, test } from '../support/extension';

test('collects current-workspace chat IDs and restricted-project warnings inside an isolated Chromium world', async ({ context, page }) => {
  const history = await build({ entryPoints: ['src/content/adapters/chatgpt/account-history.ts'],
    bundle: true, format: 'iife', globalName: 'turnMapCatalogQA', write: false });
  const seen: string[] = [];
  let limited = false;
  await page.route('https://chatgpt.com/**', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    if (req.isNavigationRequest()) return route.fulfill({ contentType: 'text/html',
      body: '<!doctype html><title>Open chat</title><nav><a href="/c/sidebar">Sidebar chat</a></nav>' +
        '<main><p><a href="/c/mentioned-in-a-reply">Quoted link</a></p></main>' });
    seen.push(path);
    if (path === '/api/auth/session') return route.fulfill({ json: { accessToken: 'local-fixture' } });
    expect(await req.headerValue('Authorization')).toBe('Bearer local-fixture');
    if (path === '/backend-api/conversations') {
      if (limited) return route.fulfill({ status: 429, json: {} });
      const items = url.searchParams.get('is_archived') === 'true' ? [] : [{ id: 'ordinary', title: 'Ordinary' }];
      return route.fulfill({ json: { items, total: 81, has_more: false } });
    }
    if (path.endsWith('/snorlax/sidebar')) return route.fulfill({ json: { items: [
      { gizmo: { id: 'g-p-denied' } }, { gizmo: { id: 'g-p-healthy' } },
    ], cursor: null } });
    if (path.endsWith('/g-p-denied/conversations')) return route.fulfill({ status: 403, json: { error: 'local-test-body' } });
    if (path.endsWith('/g-p-healthy/conversations')) {
      const older = url.searchParams.get('cursor') === '9';
      return route.fulfill({ json: { items: [{ id: older ? 'project-older' : 'project-latest' }], has_more: !older, next_cursor: older ? null : 9 } });
    }
    return route.abort();
  });
  await page.goto('https://chatgpt.com/c/open');
  const cdp = await context.newCDPSession(page);
  try {
    const { frameTree } = await cdp.send('Page.getFrameTree');
    const { executionContextId } = await cdp.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'turnmap-catalog-qa' });
    const catalog = async () => {
      const evaluation = await cdp.send('Runtime.evaluate', { contextId: executionContextId, awaitPromise: true, returnByValue: true,
        expression: history.outputFiles[0]!.text + '\nturnMapCatalogQA.createAccountHistory().listCatalog(new AbortController().signal)' });
      if (evaluation.exceptionDetails) throw new Error(evaluation.exceptionDetails.text);
      const result = evaluation.result.value as Result<HistoryCatalog>;
      if (!result.ok) throw new Error(result.error.code);
      return result.value;
    };
    const first = await catalog();
    expect(first.conversations.map(row => row.conversationId).sort()).toEqual(['open','ordinary','project-latest','project-older','sidebar']);
    expect(first.warnings.join(' ')).toContain('g-p-denied');
    expect(JSON.stringify(first)).not.toContain('local-test-body');
    limited = true;
    seen.length = 0;
    const fallback = await catalog();
    expect(seen).toEqual(['/api/auth/session','/backend-api/conversations']);
    expect(fallback.conversations.map(row => row.conversationId)).toEqual(['open','sidebar']);
    expect(fallback.warnings.join(' ')).toMatch(/频率/u);
    expect(JSON.stringify(fallback)).not.toContain('local-fixture');
  } finally { await cdp.detach(); }
});
