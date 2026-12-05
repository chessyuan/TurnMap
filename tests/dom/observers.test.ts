import { expect, it, vi } from 'vitest';
import { createChatGPTAdapter } from '../../src/content/adapters/chatgpt';
import { controller, delivered, ids, observe, thread, turn } from './fixture';

it('starts cold and supports a main container mounted after the route', async () => {
  document.body.replaceChildren();
  const registration = vi.spyOn(MutationObserver.prototype, 'observe');
  const stream = observe();
  expect(registration).not.toHaveBeenCalled();
  expect(ids(await stream.next())).toEqual([]);
  const main = document.createElement('main');
  main.append(turn('m', 'mounted'));
  document.body.append(main);
  expect(ids(await stream.next())).toEqual(['m']);
});

it('resumes live capture and reading after the route shell takes over five seconds to mount', async () => {
  vi.useFakeTimers();
  document.body.replaceChildren();
  const stream = observe();
  const reading = stream.adapter.watchReading!('example', stream.ctrl.signal)[Symbol.asyncIterator]();
  expect(ids(await stream.next())).toEqual([]);
  expect(await reading.next()).toMatchObject({ value: { ok: true, value: null } });
  await vi.advanceTimersByTimeAsync(8_000);
  const main = document.createElement('main');
  const row = turn('sent', 'sent prompt');
  vi.spyOn(row.firstElementChild!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 60, 240, 40));
  main.append(row);
  document.body.append(main);
  await vi.advanceTimersByTimeAsync(64);
  expect(ids(await stream.next())).toEqual(['sent']);
  expect(await reading.next()).toMatchObject({ value: { ok: true, value: { messageId: 'sent' } } });
});

it('collects from the active transcript when an earlier offstage copy of this chat remains mounted', async () => {
  const stale = document.createElement('section');
  stale.dataset.appShellActivePage = 'false';
  stale.innerHTML = '<div data-app-action-timeline-scroll role="region"><div data-thread-find-target="conversation"></div></div>';
  stale.firstElementChild!.firstElementChild!.append(turn('first', 'first question'));
  const active = stale.cloneNode(true) as HTMLElement;
  active.dataset.appShellActivePage = 'true';
  active.firstElementChild!.firstElementChild!.append(turn('second', 'now on the active page'));
  document.body.replaceChildren(stale, active);
  expect(ids(await observe().next())).toEqual(['first', 'second']);
});

it('selects the bound route and switches copies on shell-attribute changes alone', async () => {
  function frame(id: string, active: boolean) {
    const shell = document.createElement('section');
    shell.dataset.appShellActivePage = String(active);
    const root = document.createElement('div');
    root.dataset.chatgptConversationSelectionTarget = id;
    root.dataset.threadFindTarget = 'conversation';
    root.append(turn('shared', 'same ID in both copies'));
    shell.append(root);
    return shell;
  }
  const other = frame('another-chat', true);
  other.firstElementChild!.append(turn('foreign', 'other chat'));
  const outgoing = frame('example', true), incoming = frame('example', false);
  incoming.firstElementChild!.append(turn('new', 'now visible'));
  document.body.replaceChildren(other, outgoing, incoming);
  const stream = observe();
  expect(ids(await stream.next())).toEqual(['shared']);
  outgoing.dataset.appShellActivePage = 'false';
  incoming.dataset.appShellActivePage = 'true';
  expect(ids(await stream.next())).toEqual(['shared','new']);
});

it('retains each rendered virtual window while the consumer is busy', async () => {
  const a = turn('a', 'old');
  const b = turn('b', 'middle');
  const c = turn('c', 'latest');
  thread().append(c);
  const stream = observe();
  expect(ids(await stream.next())).toEqual(['c']);
  thread().prepend(b);
  await delivered();
  c.remove();
  await delivered();
  thread().prepend(a);
  await delivered();
  b.remove();
  await delivered();
  const first = await stream.next();
  const second = await stream.next();
  const third = await stream.next();
  const fourth = await stream.next();
  expect([first, second, third, fourth].map(ids)).toEqual([['b','c'],['b'],['a','b'],['a']]);
  expect(first.messages[1]?.text).toBe('latest');
  expect(fourth.observedAt).toBeGreaterThan(first.observedAt);
});

it('delivers live observations immediately while the ordered consumer is paused', async () => {
  thread().append(turn('old', 'first'));
  const life = controller();
  const seen = vi.fn();
  const iter = createChatGPTAdapter(document).observe('example', life.signal, seen)[Symbol.asyncIterator]();
  const initial = (await iter.next()).value;
  expect(seen).toHaveBeenCalledWith(initial.value);
  thread().append(turn('sent', 'just sent'));
  await delivered();
  expect(seen.mock.lastCall?.[0].messages.map((m: { messageId: string }) => m.messageId)).toEqual(['old','sent']);
  expect((await iter.next()).value.value).toBe(seen.mock.lastCall?.[0]);
  life.abort();
  thread().append(turn('late', 'other route'));
  await delivered();
  expect(seen).toHaveBeenCalledTimes(2);
});

it('uses a witnessed adjacent sibling to order a disjoint replacement in one render', async () => {
  const known = turn('known', 'old window');
  thread().append(known);
  const stream = observe();
  await stream.next();
  thread().insertBefore(turn('earlier', 'new window'), known);
  known.remove();
  const snapshot = await stream.next();
  expect(ids(snapshot)).toEqual(['earlier']);
  expect(snapshot.placement).toEqual({ kind: 'before', anchorId: 'known' });
});

it('rejects a disjoint jump without adjacency evidence', async () => {
  thread().append(turn('x','first'));
  const stream = observe();
  await stream.next();
  thread().replaceChildren(turn('other','unknown order'));
  expect(await stream.iterator.next()).toMatchObject({ done: false, value: { ok: false, error: { code: 'ORDER_CONFLICT' } } });
  expect((await stream.iterator.next()).done).toBe(true);
});

it('tracks in-place reuse of virtual row elements by their new stable identities', async () => {
  const rows = [turn('m3','third'), turn('m4','fourth')];
  thread().append(...rows);
  const stream = observe();
  await stream.next();
  rows.forEach((row, i) => {
    row.firstElementChild!.setAttribute('data-message-id','m' + (i + 2));
    row.firstElementChild!.textContent = i ? 'third' : 'second';
  });
  const snapshot = await stream.next();
  expect(ids(snapshot)).toEqual(['m2','m3']);
  expect(snapshot.messages.map((m) => m.text)).toEqual(['second','third']);
});

it('coalesces queued edits without losing the insertion anchor for a new window', async () => {
  const known = turn('known','visible','user',4);
  thread().append(known);
  const stream = observe();
  await stream.next();
  const earlier = turn('earlier','part','assistant',3);
  thread().replaceChildren(earlier);
  await delivered();
  earlier.firstElementChild!.textContent = 'latest edit';
  await delivered();
  const batch = await stream.next();
  expect(batch.placement).toEqual({ kind: 'before', anchorId: 'known' });
  expect(batch.messages[0]?.text).toBe('latest edit');
});

it('isolates old-route nodes when pushState changes the URL before the DOM', async () => {
  thread().append(turn('old','old body'));
  const adapter = createChatGPTAdapter(document);
  const old = observe(adapter);
  await old.next();
  const ended = old.iterator.next();
  history.pushState({}, '', '/c/next');
  expect(await ended).toMatchObject({ value: { error: { code: 'CONVERSATION_CHANGED' } } });
  const next = observe(createChatGPTAdapter(document), 'next');
  expect(ids(await next.next())).toEqual([]);
  thread().replaceChildren(turn('new','new body'));
  expect((await next.next()).messages[0]).toMatchObject({ conversationId: 'next', messageId: 'new' });
});

it('disconnects and resolves a pending next on early return', async () => {
  const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');
  const stream = observe();
  await stream.next();
  const blocked = stream.iterator.next();
  await stream.iterator.return!();
  expect((await blocked).done).toBe(true);
  expect(disconnect).toHaveBeenCalledTimes(1);
  thread().append(turn('after','late'));
  expect((await stream.iterator.next()).done).toBe(true);
});

it('reports abort exactly once and removes the observer and route listeners', async () => {
  const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');
  const remove = vi.spyOn(window, 'removeEventListener');
  const stream = observe();
  await stream.next();
  const pending = stream.iterator.next();
  stream.ctrl.abort();
  expect(await pending).toMatchObject({ value: { ok: false, error: { code: 'ABORTED' } } });
  expect((await stream.iterator.next()).done).toBe(true);
  expect(disconnect).toHaveBeenCalledTimes(1);
  expect(remove.mock.calls.some(([event]) => event === 'popstate')).toBe(true);
});

it('pre-aborted streams finish without collecting any message text', async () => {
  const ctrl = controller();
  ctrl.abort();
  const iter = createChatGPTAdapter(document).observe('example', ctrl.signal)[Symbol.asyncIterator]();
  expect(await iter.next()).toMatchObject({ value: { error: { code: 'ABORTED' } } });
  expect((await iter.next()).done).toBe(true);
});
