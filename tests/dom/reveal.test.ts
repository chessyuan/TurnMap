import { expect, it, vi } from 'vitest';
import { createChatGPTAdapter } from '../../src/content/adapters/chatgpt';
import { controller, observe, thread, turn } from './fixture';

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

it.each(['abort', 'route'] as const)('stops a pending shell reveal on %s before a late remount', async cause => {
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
  else history.pushState({}, '', '/c/next');
  shell.append(body);
  expect(await jump).toMatchObject({ error: { code: cause === 'abort' ? 'ABORTED' : 'CONVERSATION_CHANGED' } });
  expect(lateScroll).not.toHaveBeenCalled();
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
