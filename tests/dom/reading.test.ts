import { expect, it, vi } from 'vitest';
import { createChatGPTAdapter } from '../../src/content/adapters/chatgpt';
import { controller, observe, thread, turn } from './fixture';

function answer() {
  const row = turn('a','', 'assistant');
  row.firstElementChild!.innerHTML = '<div class="markdown"><h2>Same</h2><p>one</p><h3>Same</h3><p>two</p>'
    + '<h2>Same</h2><div hidden><h2>Private</h2></div><pre><code>## code</code></pre></div>';
  return row;
}

function bounds(el: Element, top: number, height: number) {
  return vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, top, 240, height));
}

it('ships shared heading descriptors in DOM order with stable keys for duplicate H2 and H3', async () => {
  const row = answer();
  thread().append(row);
  const headings = (await observe().next()).messages[0]!.headings!;
  expect(headings.map(({ level, text }) => [level, text])).toEqual([[2,'Same'],[3,'Same'],[2,'Same']]);
  expect(new Set(headings.map((h) => h.id)).size).toBe(3);
  const rebuilt = answer();
  rebuilt.querySelector('.markdown')!.insertAdjacentHTML('afterbegin','<h1>Unrelated</h1>');
  row.replaceWith(rebuilt);
  const current = (await observe().next()).messages[0]!.headings!;
  expect(current.slice(1)).toEqual(headings);
});

it('re-resolves a rebuilt heading and rejects an unmounted, ambiguous or offscreen heading', async () => {
  const row = answer();
  thread().append(row);
  const stream = observe();
  const headings = (await stream.next()).messages[0]!.headings!;
  const ref = { conversationId: 'example', messageId: 'a', headingId: headings[2]!.id };
  expect(stream.adapter.supportsHeadingTargets).toBe(true);
  const rebuilt = answer();
  row.replaceWith(rebuilt);
  const heading = rebuilt.querySelectorAll('h2')[1]!;
  const visible = bounds(heading,80,25);
  bounds(rebuilt.firstElementChild!,50,150);
  const scroll = vi.spyOn(heading, 'scrollIntoView').mockImplementation(() => {});
  const parentScroll = vi.spyOn(rebuilt.firstElementChild!, 'scrollIntoView');
  expect(await stream.adapter.reveal(ref)).toEqual({ ok: true, value: undefined });
  expect(scroll).toHaveBeenCalledOnce();
  expect(parentScroll).not.toHaveBeenCalled();
  visible.mockReturnValue(new DOMRect(0,5_000,200,25));
  expect(await stream.adapter.reveal(ref)).toMatchObject({ error: { code: 'NOT_RENDERED' } });
  const duplicate = answer();
  visible.mockReturnValue(new DOMRect(0,80,240,25));
  bounds(duplicate.querySelectorAll('h2')[1]!,90,25);
  thread().append(duplicate);
  expect(await stream.adapter.reveal(ref)).toMatchObject({ error: { code: 'NOT_RENDERED' } });
  expect(scroll).toHaveBeenCalledTimes(2);
  duplicate.remove();
  heading.remove();
  expect(await stream.adapter.reveal(ref)).toMatchObject({ error: { code: 'NOT_RENDERED' } });
  expect(await stream.adapter.reveal({ ...ref, headingId: headings[0]!.id })).toMatchObject({ error: { code: 'NOT_RENDERED' } });
});

it('follows viewport geometry across two sections, DOM replacement and an empty view', async () => {
  const row = answer();
  thread().append(row);
  const adapter = createChatGPTAdapter(document);
  const headings = (await observe(adapter).next()).messages[0]!.headings!;
  const feed = thread();
  feed.style.overflowY = 'auto';
  Object.defineProperties(feed, { clientHeight: { value: 200 }, scrollHeight: { value: 1600 } });
  bounds(feed,40,200);
  bounds(row.firstElementChild!,40,600);
  bounds(row.querySelector('h2')!,45,30);
  const second = bounds(row.querySelector('h3')!,175,30);
  bounds(row.querySelectorAll('h2')[1]!,350,30);
  const iter = adapter.watchReading!('example', controller().signal)[Symbol.asyncIterator]();
  expect(await iter.next()).toMatchObject({ value: { ok: true, value: { messageId: 'a', headingId: headings[0]!.id } } });
  second.mockReturnValue(new DOMRect(0,65,240,30));
  feed.dispatchEvent(new Event('scroll'));
  expect(await iter.next()).toMatchObject({ value: { value: { headingId: headings[1]!.id } } });
  const different = turn('other','visible');
  bounds(different.firstElementChild!,60,60);
  feed.replaceChildren(different);
  expect(await iter.next()).toEqual({ done: false, value: { ok: true, value: { conversationId: 'example', messageId: 'other' } } });
  feed.replaceChildren();
  expect(await iter.next()).toEqual({ done: false, value: { ok: true, value: null } });
  await iter.return?.();
});

it('cleans up scroll hooks, animation frames and pending consumers on return, abort and route changes', async () => {
  const adapter = createChatGPTAdapter(document);
  const disconnect = vi.spyOn(MutationObserver.prototype,'disconnect');
  const remove = vi.spyOn(document,'removeEventListener');
  const cancel = vi.spyOn(window,'cancelAnimationFrame');
  const ctrl = controller();
  const make = () => adapter.watchReading!('example', ctrl.signal)[Symbol.asyncIterator]();
  const first = make();
  expect(await first.next()).toMatchObject({ value: { ok: true, value: null } });
  const pending = first.next();
  thread().dispatchEvent(new Event('scroll'));
  await first.return?.();
  expect((await pending).done).toBe(true);
  expect(cancel).toHaveBeenCalled();
  const second = make();
  await second.next();
  ctrl.abort();
  expect(await second.next()).toMatchObject({ value: { error: { code: 'ABORTED' } } });
  expect((await second.next()).done).toBe(true);
  const third = adapter.watchReading!('example', controller().signal)[Symbol.asyncIterator]();
  await third.next();
  history.pushState({}, '', '/c/changed');
  window.dispatchEvent(new Event('popstate'));
  expect(await third.next()).toMatchObject({ value: { error: { code: 'CONVERSATION_CHANGED' } } });
  expect((await third.next()).done).toBe(true);
  expect(disconnect).toHaveBeenCalledTimes(3);
  expect(remove.mock.calls.filter(([name]) => name === 'scroll')).toHaveLength(3);
});
