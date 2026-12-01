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

test('reads the scrolled section and verifies a repeated heading after a real DOM remount', async ({ page }) => {
  const bundle = await build({
    entryPoints: ['src/content/adapters/chatgpt/index.ts'],
    bundle: true, format: 'iife', globalName: 'turnMapFixture', write: false,
  });
  await page.route('https://chatgpt.com/**', (route) => route.fulfill({ contentType: 'text/html', body: [
    '<!doctype html><style>#feed{height:180px;width:320px;overflow:auto;overflow-anchor:none}',
    'h2,h3{height:32px;margin:0}p{height:180px;margin:0}</style><main><div id="feed"><article>',
    '<div data-message-id="a" data-message-author-role="assistant"><div class="markdown">',
    '<h2>Repeat</h2><p>First</p><h3>Repeat</h3><p>Second</p><h2>Repeat</h2><p>Third</p>',
    '</div></div></article></div></main>',
  ].join('') }));
  await page.goto('https://chatgpt.com/c/example');
  await page.addScriptTag({ content: bundle.outputFiles[0]!.text });
  const evidence = await page.evaluate(async () => {
    const adapter = window.turnMapFixture.createChatGPTAdapter(document);
    const ctrl = new AbortController();
    const snapshot = adapter.observe('example', ctrl.signal)[Symbol.asyncIterator]();
    const reading = adapter.watchReading!('example', ctrl.signal)[Symbol.asyncIterator]();
    try {
      const initial = await snapshot.next();
      if (initial.done || !initial.value.ok) throw new Error('Missing DOM snapshot');
      const headings = initial.value.value.messages[0]!.headings!;
      const baseline = await reading.next();
      const feed = document.getElementById('feed')!;
      const h3 = feed.querySelector('h3')!;
      feed.scrollTop += h3.getBoundingClientRect().top - feed.getBoundingClientRect().top - 8;
      const fromScroll = await reading.next();
      const original = feed.querySelector('article')!;
      const replacement = original.cloneNode(true) as Element;
      original.replaceWith(replacement);
      const target = { conversationId: 'example', messageId: 'a', headingId: headings[2]!.id };
      const located = await adapter.reveal(target);
      const exact = replacement.querySelectorAll('h2')[1]!;
      const inFeed = (el: Element) => {
        const a = el.getBoundingClientRect(), b = feed.getBoundingClientRect();
        return a.bottom > b.top && a.top < b.bottom;
      };
      const exactVisible = inFeed(exact);
      const firstVisible = inFeed(replacement.querySelector('h2')!);
      exact.remove();
      const missing = await adapter.reveal(target);
      history.pushState({}, '', '/c/other');
      const ended = await reading.next();
      return { headings, baseline: baseline.value, fromScroll: fromScroll.value, located, exactVisible, firstVisible,
        missing, ended: ended.value, closed: (await reading.next()).done };
    } finally { ctrl.abort(); await snapshot.return?.(); await reading.return?.(); }
  });
  expect(evidence.headings.map((h) => h.level)).toEqual([2,3,2]);
  expect(new Set(evidence.headings.map((h) => h.id)).size).toBe(3);
  expect(evidence.baseline).toMatchObject({ ok: true, value: { messageId: 'a', headingId: evidence.headings[0]!.id } });
  expect(evidence.fromScroll).toMatchObject({ ok: true, value: { messageId: 'a', headingId: evidence.headings[1]!.id } });
  expect(evidence.located.ok && evidence.exactVisible).toBe(true);
  expect(evidence.firstVisible).toBe(false);
  expect(evidence.missing).toMatchObject({ error: { code: 'NOT_RENDERED' } });
  expect(evidence.ended).toMatchObject({ error: { code: 'CONVERSATION_CHANGED' } });
  expect(evidence.closed).toBe(true);
  await page.evaluate(() => history.replaceState({}, '', '/c/example'));
  await page.reload();
  await page.addScriptTag({ content: bundle.outputFiles[0]!.text });
  const reloaded = await page.evaluate(async () => {
    const ctrl = new AbortController();
    try {
      const adapter = window.turnMapFixture.createChatGPTAdapter(document);
      for await (const item of adapter.observe('example', ctrl.signal)) {
        if (!item.ok) throw new Error(item.error.code);
        return item.value.messages[0]?.headings;
      }
    } finally { ctrl.abort(); }
  });
  expect(reloaded).toEqual(evidence.headings);
});
