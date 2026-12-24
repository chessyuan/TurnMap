import { expect, it, vi } from 'vitest';
import { createChatGPTAdapter } from '../../src/content/adapters/chatgpt';
import { controller, observe, thread, turn } from './fixture';

it('limits an unmounted first window to the jump deadline and never replays a timed-out click', async () => {
  vi.useFakeTimers();
  const readOrder = vi.fn();
  const stream = observe(createChatGPTAdapter(document, readOrder));
  expect((await stream.next()).messages).toHaveLength(0);
  const jump = stream.adapter.reveal({ conversationId: 'example', messageId: 'wanted' });
  await vi.advanceTimersByTimeAsync(15_001);
  expect(await jump).toMatchObject({ error: { code: 'ADAPTER_UNAVAILABLE' } });
  const row = turn('wanted', '继续');
  const scroll = vi.spyOn(row.firstElementChild!, 'scrollIntoView');
  thread().append(row);
  await vi.advanceTimersByTimeAsync(500);
  expect(scroll).not.toHaveBeenCalled();
  expect(readOrder).not.toHaveBeenCalled();
});

it('releases a pending reveal when the initial observer is closed', async () => {
  const stream = observe();
  await stream.next();
  const jump = stream.adapter.reveal({ conversationId: 'example', messageId: 'wanted' });
  await stream.iterator.return?.();
  expect(await jump).toMatchObject({ error: { code: 'ABORTED' } });
});

it('does not let a one-shot branch check block navigation in a mounted conversation', async () => {
  const row = turn('wanted', '继续');
  thread().append(row);
  vi.spyOn(row.firstElementChild!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 60, 200, 30));
  const stream = observe();
  await stream.next();
  await new Promise(resolve => requestAnimationFrame(resolve));
  const check = observe(stream.adapter);
  await check.next();
  const jump = stream.adapter.reveal({ conversationId: 'example', messageId: 'wanted' });
  await check.iterator.return?.();
  expect(await jump).toEqual({ ok: true, value: undefined });
});

it('uses a previously observed turn shell to reveal the exact heading after a delayed remount', async () => {
  const shell = turn('answer', '', 'assistant');
  shell.dataset.turnIdContainer = 'request-42';
  const content = shell.firstElementChild!;
  content.innerHTML = '<div class="markdown"><h2>相同</h2><p>中间</p><h2>相同</h2></div>';
  thread().append(shell);
  const stream = observe();
  const headings = (await stream.next()).messages[0]!.headings!;
  content.remove();
  vi.spyOn(shell, 'scrollIntoView').mockImplementation(() => {
    setTimeout(() => { shell.append(content); }, 140);
  });
  const heading = content.querySelectorAll('h2')[1]!;
  let inView = false;
  vi.spyOn(heading, 'scrollIntoView').mockImplementation(() => { inView = true; });
  vi.spyOn(heading, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, inView ? 100 : 3000, 200, 25));
  const result = await stream.adapter.reveal({ conversationId: 'example', messageId: 'answer', headingId: headings[1]!.id });
  expect(result).toEqual({ ok: true, value: undefined });
  expect(inView).toBe(true);
});

it('verifies the public body when a display:contents message wrapper has no layout box', async () => {
  const row = turn('exact', '');
  const source = row.firstElementChild! as HTMLElement;
  source.style.display = 'contents';
  source.innerHTML = '<div data-user-message-bubble="true">继续</div>';
  thread().append(turn('another', '继续'), row);
  const bubble = source.firstElementChild!;
  let inView = false;
  vi.spyOn(bubble, 'scrollIntoView').mockImplementation(() => { inView = true; });
  vi.spyOn(bubble, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, inView ? 75 : 2000, 120, 40));
  const adapter = createChatGPTAdapter(document);
  expect(await adapter.reveal({ conversationId: 'example', messageId: 'exact' }))
    .toEqual({ ok: true, value: undefined });
  expect(inView).toBe(true);
  const reading = adapter.watchReading!('example', controller().signal)[Symbol.asyncIterator]();
  expect((await reading.next()).value).toMatchObject({ ok: true, value: { messageId: 'exact' } });
  await reading.return?.();
});

it.each(['abort', 'route', 'hidden', 'freeze', 'pagehide'] as const)('stops a pending shell reveal on %s before a late remount', async cause => {
  const shell = turn('m1','继续');
  shell.dataset.turnKey = 'm1';
  const body = shell.firstElementChild!;
  const lateScroll = vi.spyOn(body, 'scrollIntoView');
  thread().append(shell);
  const stream = observe();
  await stream.next();
  body.remove();
  const ctrl = controller();
  const started = vi.spyOn(shell, 'scrollIntoView');
  const jump = stream.adapter.reveal({ conversationId: 'example', messageId: 'm1' }, ctrl.signal);
  await vi.waitFor(() => expect(started).toHaveBeenCalled());
  if (cause === 'abort') ctrl.abort();
  else if (cause === 'hidden') {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
  } else if (cause === 'freeze') document.dispatchEvent(new Event('freeze'));
  else if (cause === 'pagehide') window.dispatchEvent(new Event('pagehide'));
  else history.pushState({}, '', '/c/next');
  shell.append(body);
  expect(await jump).toMatchObject({ error: { code: cause === 'route' ? 'CONVERSATION_CHANGED' : 'ABORTED' } });
  expect(lateScroll).not.toHaveBeenCalled();
});

it('does not reopen a legacy placeholder when a long-settled message disappears', async () => {
  vi.useFakeTimers();
  const shell = turn('selected', '继续');
  shell.dataset.turnKey = 'selected';
  const body = shell.firstElementChild!;
  thread().append(shell);
  const stream = observe();
  await stream.next();
  vi.spyOn(body, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 100, 200, 40));
  const reopen = vi.spyOn(shell, 'scrollIntoView');
  const jump = stream.adapter.reveal({ conversationId: 'example', messageId: 'selected' }, stream.ctrl.signal);
  await vi.advanceTimersByTimeAsync(500);
  expect(await jump).toEqual({ ok: true, value: undefined });
  await vi.advanceTimersByTimeAsync(4000);
  body.remove();
  await vi.advanceTimersByTimeAsync(1000);
  expect(reopen).not.toHaveBeenCalled();
});

it('restores the reading position after a recycled shell mounts a different message with identical text', async () => {
  vi.useFakeTimers();
  const feed = thread();
  feed.style.overflowY = 'auto';
  Object.defineProperties(feed, {
    clientHeight: { configurable: true, value: 200 }, scrollHeight: { configurable: true, value: 10000 },
  });
  feed.scrollTop = 9000;
  const shell = turn('wanted', '继续');
  shell.dataset.turnIdContainer = 'shared-slot';
  feed.append(shell);
  const stream = observe();
  await stream.next();
  shell.replaceChildren();
  vi.spyOn(shell, 'scrollIntoView').mockImplementation(() => {
    feed.scrollTop = 900;
    shell.append(turn('other-branch', '继续').firstElementChild!);
  });
  const jump = stream.adapter.reveal({ conversationId: 'example', messageId: 'wanted' });
  await vi.advanceTimersByTimeAsync(16_000);
  expect(await jump).toMatchObject({ error: { code: 'NOT_RENDERED' } });
  expect(feed.scrollTop).toBe(9000);
});

it('gives up a blocked order read without keeping the full virtual scroll budget busy', async () => {
  vi.useFakeTimers();
  const readOrder = vi.fn((_id: string, _signal: AbortSignal) => new Promise<never>(() => {}));
  const adapter = createChatGPTAdapter(document, readOrder);
  const done = vi.fn();
  void adapter.reveal({ conversationId: 'example', messageId: 'elsewhere' }, controller().signal).then(done);
  await vi.advanceTimersByTimeAsync(2200);
  expect(done).toHaveBeenCalledWith(expect.objectContaining({ ok: false, error: expect.objectContaining({ code: 'UNAVAILABLE' }) }));
  expect(readOrder.mock.calls[0]![1].aborted).toBe(true);
});

it('aborts even if the worker has not replied with the stored order', async () => {
  const readOrder = vi.fn(() => new Promise<never>(() => {}));
  const adapter = createChatGPTAdapter(document, readOrder);
  const ctrl = controller();
  const jump = adapter.reveal({ conversationId: 'example', messageId: 'elsewhere' }, ctrl.signal);
  await vi.waitFor(() => expect(readOrder).toHaveBeenCalledOnce());
  ctrl.abort();
  expect(await Promise.race([jump, new Promise(resolve => setTimeout(resolve, 300, 'still pending'))]))
    .toMatchObject({ error: { code: 'ABORTED' } });
});

it('can leave the middle of a very tall answer to reveal the immediately following question', async () => {
  const feed = thread();
  feed.style.overflowY = 'auto';
  const giant = turn('m120', 'A very tall answer', 'assistant');
  feed.append(giant);
  const body = giant.firstElementChild!;
  const target = turn('m121', '继续');
  let top = 30_000;
  Object.defineProperties(feed, {
    clientHeight: { configurable: true, value: 300 }, scrollHeight: { configurable: true, value: 100_000 },
    scrollTop: { configurable: true, get: () => top },
  });
  vi.spyOn(feed, 'getBoundingClientRect').mockReturnValue(new DOMRect(0,0,600,300));
  vi.spyOn(body, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 5_000 - top, 600, 50_000));
  vi.spyOn(target.firstElementChild!, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 55_000 - top, 550, 40));
  vi.spyOn(target.firstElementChild!, 'scrollIntoView').mockImplementation(() => { top = 54_900; });
  vi.spyOn(feed, 'scrollTo').mockImplementation((value: number | ScrollToOptions) => {
    top = typeof value === 'number' ? value : value.top ?? top;
    if (top + 300 > 55_000 && top < 55_040 && !target.isConnected) feed.append(target);
  });
  const order = Array.from({ length: 1000 }, (_, i) => 'm' + i);
  const adapter = createChatGPTAdapter(document, async () => ({ ok: true, value: order }));
  vi.useFakeTimers();
  const jump = adapter.reveal({ conversationId: 'example', messageId: 'm121' });
  await vi.advanceTimersByTimeAsync(16_000);
  expect(await jump).toEqual({ ok: true, value: undefined });
});

it('yields to an independent scroll between aiming and checking the exact message', async () => {
  const feed = thread();
  feed.style.overflowY = 'auto';
  const row = turn('selected', '继续');
  feed.append(row);
  const body = row.firstElementChild!;
  Object.defineProperties(feed, {
    clientHeight: { configurable: true, value: 240 }, scrollHeight: { configurable: true, value: 6000 },
  });
  vi.spyOn(feed, 'getBoundingClientRect').mockReturnValue(new DOMRect(0,0,600,240));
  vi.spyOn(body, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 1200 - feed.scrollTop, 300, 40));
  const aim = vi.spyOn(body, 'scrollIntoView').mockImplementation(() => { feed.scrollTop = 1100; });
  const jump = createChatGPTAdapter(document).reveal({ conversationId: 'example', messageId: 'selected' });
  expect(feed.scrollTop).toBe(1100);
  feed.scrollTop = 2300;
  expect(await jump).toMatchObject({ error: { code: 'ABORTED' } });
  expect(feed.scrollTop).toBe(2300);
  expect(aim).toHaveBeenCalledOnce();
});

it('hands a verified landing to the anchor even while preceding text grows on every frame', async () => {
  vi.useFakeTimers();
  const feed = thread();
  feed.style.overflowY = 'auto';
  const row = turn('selected', '继续');
  feed.append(row);
  const body = row.firstElementChild!;
  let offset = 1200;
  Object.defineProperties(feed, {
    clientHeight: { configurable: true, value: 240 }, scrollHeight: { configurable: true, get: () => offset + 6000 },
  });
  vi.spyOn(feed, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 240));
  vi.spyOn(body, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, offset - feed.scrollTop, 300, 40));
  vi.spyOn(body, 'scrollIntoView').mockImplementation(() => { feed.scrollTop = offset - 100; });
  const input = controller();
  const growth = setInterval(() => { offset += 12; }, 16);
  try {
    const jump = createChatGPTAdapter(document).reveal({ conversationId: 'example', messageId: 'selected' }, input.signal);
    let completed = false;
    void jump.then(result => { completed = result.ok; });
    await vi.advanceTimersByTimeAsync(512);
    expect(completed).toBe(true);
  } finally {
    clearInterval(growth);
    input.abort();
  }
});
