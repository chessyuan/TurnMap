import { build } from 'esbuild';
import type { ChatGPTAdapter } from '../../src/shared';
import { expect, test } from '../support/extension';

declare global {
  interface Window { turnMapFixture: { createChatGPTAdapter(doc: Document): ChatGPTAdapter } }
}

test('normal scroll loads an earlier window, reveals an exact ID and cleans up on SPA navigation', async ({ page }) => {
  const bundle = await build({
    entryPoints: ['src/content/adapters/chatgpt/index.ts'],
    bundle: true, format: 'iife', globalName: 'turnMapFixture', write: false,
  });
  await page.route('https://chatgpt.com/**', (route) => route.fulfill({ contentType: 'text/html', body: [
    '<!doctype html><title>Local adapter fixture</title><style>',
    '#feed{height:160px;width:320px;overflow-y:auto;overflow-anchor:none}article{height:96px}.private{display:none}',
    '</style><main><div id="feed" role="feed">',
    ...[2,3,4,5,6].map((n) => '<article role="article" aria-setsize="6" aria-posinset="' + n
      + '"><p data-message-author-role="user" data-message-id="m' + n + '">same<span class="private">private</span></p></article>'),
    '</div></main>',
  ].join('') }));
  await page.goto('https://chatgpt.com/c/example');
  await page.addScriptTag({ content: bundle.outputFiles[0]!.text });
  const result = await page.evaluate(async () => {
    const feed = document.querySelector<HTMLElement>('#feed')!;
    feed.scrollTop = feed.scrollHeight;
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    let scrolls = 0;
    feed.addEventListener('scroll', () => {
      scrolls++;
      if (feed.scrollTop || feed.querySelector('[data-message-id="m1"]')) return;
      const item = document.createElement('article');
      item.setAttribute('aria-posinset','1'); item.setAttribute('aria-setsize','6');
      item.innerHTML = '<p data-message-author-role="assistant" data-message-id="m1">earliest</p>';
      feed.prepend(item);
      feed.lastElementChild?.remove();
    });
    const adapter = window.turnMapFixture.createChatGPTAdapter(document);
    const ctrl = new AbortController();
    const stream = adapter.observe('example', ctrl.signal)[Symbol.asyncIterator]();
    try {
      const initial = (await stream.next()).value;
      const step = await adapter.readOlder('example', ctrl.signal);
      const update = (await stream.next()).value;
      const target = { conversationId: 'example', messageId: 'm4' };
      const located = await adapter.reveal(target);
      const box = feed.querySelector('[data-message-id="m4"]')!.getBoundingClientRect();
      const container = feed.getBoundingClientRect();
      history.pushState({}, '', '/c/next');
      const end = (await stream.next()).value;
      return {
        texts: initial.ok ? initial.value.messages.map((m: { text: string }) => m.text) : [],
        step, first: update.ok ? update.value.messages[0].messageId : null,
        located, inView: box.bottom > container.top && box.top < container.bottom,
        scrolls, end, closed: (await stream.next()).done,
      };
    } finally { ctrl.abort(); await stream.return?.(); }
  });
  expect(result.texts).toEqual(Array(5).fill('same'));
  expect(result.step).toMatchObject({ ok: true, value: { kind: 'snapshot', snapshot: { historyStartReached: true } } });
  expect(result.first).toBe('m1');
  expect(result.scrolls).toBeGreaterThan(0);
  expect(result.located.ok && result.inView).toBe(true);
  expect(result.end).toMatchObject({ ok: false, error: { code: 'CONVERSATION_CHANGED' } });
  expect(result.closed).toBe(true);
});
