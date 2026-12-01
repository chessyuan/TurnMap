import { expect, it, vi } from 'vitest';
import type { ConversationSnapshot, MessageRepository } from '../../src/shared';
import { createChatGPTAdapter } from '../../src/content/adapters/chatgpt';
import { captureToRepository } from '../../src/content/extraction/capture';
import { controller, ids, observe, thread, turn, value } from './fixture';

function scrolling(onMove: (top: number) => void) {
  const feed = thread();
  feed.style.overflowY = 'auto';
  let top = 180;
  Object.defineProperties(feed, {
    clientHeight: { configurable: true, value: 120 },
    scrollHeight: { configurable: true, value: 600 },
    scrollTop: { configurable: true, get: () => top, set: (n: number) => { top = n; onMove(n); } },
  });
}

it('hands off earlier batches through the shared snapshot port while virtual rows unmount', async () => {
  thread().append(turn('m3','third','user',3), turn('m4','fourth','assistant',4));
  const adapter = createChatGPTAdapter(document);
  const ctrl = controller();
  let nextPosition = 2;
  scrolling(() => {
    const pos = nextPosition--;
    if (pos < 1) return;
    setTimeout(() => {
      thread().prepend(turn('m' + pos, 'older ' + pos, 'user', pos));
      thread().lastElementChild?.remove();
    }, 0);
  });
  const batches: ConversationSnapshot[] = [];
  const seen = new Set<string>();
  // Test-only sink typed as the real data boundary. Progress uses the acknowledged message count.
  const applySnapshot: MessageRepository['applySnapshot'] = async (snapshot) => {
    batches.push(snapshot);
    for (const m of snapshot.messages) seen.add(m.messageId);
    return { ok: true, value: { conversationId: 'example', revision: batches.length, messageCount: seen.size,
      historyStartReached: snapshot.historyStartReached } };
  };
  const progress: number[] = [];
  const capturing = captureToRepository(adapter, { applySnapshot }, 'example', ctrl.signal,
    (index) => progress.push(index.messageCount));
  await vi.waitFor(() => expect(progress).toEqual([2]));
  for (let i = 0; i < 2; i++) {
    const step = value(await adapter.readOlder('example', ctrl.signal));
    if (step.kind !== 'snapshot') throw new Error('Expected an earlier window');
    await vi.waitFor(() => expect(progress.length).toBe(i + 2));
    expect(step.snapshot.historyStartReached).toBe(i === 1);
  }
  expect(progress).toEqual([2,3,4]);
  expect(batches.map(ids)).toEqual([['m3','m4'],['m2','m3'],['m1','m2']]);
  ctrl.abort();
  expect(await capturing).toMatchObject({ error: { code: 'ABORTED' } });
});

it('publishes progress only after commit and closes capture on a repository failure', async () => {
  const ctrl = controller();
  const committed = vi.fn();
  const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const applySnapshot = vi.fn<MessageRepository['applySnapshot']>(async () => {
    await gate;
    return { ok: false, error: { code: 'QUOTA_EXCEEDED', message: 'Test capacity' } };
  });
  const capturing = captureToRepository(createChatGPTAdapter(document), { applySnapshot }, 'example', ctrl.signal, committed);
  await vi.waitFor(() => expect(applySnapshot).toHaveBeenCalledOnce());
  expect(committed).not.toHaveBeenCalled();
  release();
  expect(await capturing).toMatchObject({ error: { code: 'QUOTA_EXCEEDED' } });
  expect(committed).not.toHaveBeenCalled();
  expect(disconnect).toHaveBeenCalledOnce();
});

it('collects all 500 IDs through a virtual list with only 25 mounted turns', async () => {
  const feed = thread();
  let start = 476;
  const render = () => feed.replaceChildren(...Array.from({ length: 25 }, (_, i) => {
    const pos = start + i;
    return turn('m' + pos, 'public message ' + pos, pos % 2 ? 'user' : 'assistant', pos);
  }));
  render();
  feed.style.overflowY = 'auto';
  Object.defineProperties(feed, {
    clientHeight: { configurable: true, value: 200 }, scrollHeight: { configurable: true, value: 500 },
    scrollTop: { configurable: true, get: () => 100, set: () => {
      queueMicrotask(() => { start = Math.max(1, start - 20); render(); });
    } },
  });
  const adapter = createChatGPTAdapter(document);
  const ctrl = controller();
  const seen = new Set<string>();
  let revision = 0;
  let acknowledge: () => void;
  const nextCommit = () => new Promise<void>((resolve) => { acknowledge = resolve; });
  let ack = nextCommit();
  const capture = captureToRepository(adapter, { async applySnapshot(snapshot) {
    for (const message of snapshot.messages) seen.add(message.messageId);
    return { ok: true, value: { conversationId: 'example', revision: ++revision, messageCount: seen.size,
      historyStartReached: snapshot.historyStartReached } };
  } }, 'example', ctrl.signal, () => acknowledge());
  await ack;
  let reached = false;
  for (let i = 0; i < 24; i++) {
    ack = nextCommit();
    const page = value(await adapter.readOlder('example', ctrl.signal));
    if (page.kind !== 'snapshot') throw new Error('Unexpected stalled window');
    await ack;
    reached = page.snapshot.historyStartReached;
    expect(reached).toBe(i === 23);
  }
  ctrl.abort();
  await capture;
  expect(reached).toBe(true);
  expect(feed.children.length).toBe(25);
  expect(seen).toEqual(new Set(Array.from({ length: 500 }, (_, i) => 'm' + (i + 1))));
});

it('accepts a visible start marker before the first message, then cleans up without scrolling', async () => {
  thread().append(turn('first','question'));
  thread().insertAdjacentHTML('afterbegin', '<div data-testid="conversation-start"></div>');
  const move = vi.fn();
  scrolling(move);
  const result = value(await createChatGPTAdapter(document).readOlder('example', controller().signal));
  expect(result).toMatchObject({ kind: 'snapshot', snapshot: { historyStartReached: true } });
  expect(move).not.toHaveBeenCalled();
});

it('does not trust a hidden, embedded or mismatched first marker or a window-local turn number', async () => {
  const row = turn('m','question');
  row.dataset.testid = 'conversation-turn-1';
  row.firstElementChild!.insertAdjacentHTML('beforeend','<i data-testid="conversation-start"></i>');
  thread().append(row);
  thread().insertAdjacentHTML('afterbegin','<i data-testid="conversation-start" hidden></i><i data-first-message-id="elsewhere"></i>');
  const stream = observe();
  expect((await stream.next()).historyStartReached).toBe(false);
  thread().setAttribute('data-first-message-id','m');
  expect((await stream.next()).historyStartReached).toBe(true);
});

it('accepts verified adjoining list positions, but a gap cannot be treated as the next page', async () => {
  thread().append(turn('m4','fourth','user',4));
  const stream = observe();
  await stream.next();
  thread().replaceChildren(turn('m3','third','user',3));
  expect(await stream.next()).toMatchObject({ placement: { kind: 'before', anchorId: 'm4' } });
  thread().replaceChildren(turn('m1','first','user',1));
  expect(await stream.iterator.next()).toMatchObject({ value: { error: { code: 'ORDER_CONFLICT' } } });
});

it('keeps the beginning unknown when a virtual spacer separates the start marker and first rendered row', async () => {
  thread().innerHTML = '<span data-testid="conversation-start"></span><div style="height:2000px"></div>';
  thread().append(turn('partial','later message'));
  expect((await observe().next()).historyStartReached).toBe(false);
});

it('reports stalled after the five-second budget with no evidence at scrollTop zero', async () => {
  thread().append(turn('last','partial'));
  vi.useFakeTimers();
  const request = createChatGPTAdapter(document).readOlder('example', controller().signal);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(value(await request)).toEqual({ kind: 'stalled' });
});

it('cancels a pending read, releases BUSY and detects navigation during the next read', async () => {
  thread().append(turn('last','partial'));
  const ctrl = controller();
  const adapter = createChatGPTAdapter(document);
  const pending = adapter.readOlder('example', ctrl.signal);
  expect(await createChatGPTAdapter(document).readOlder('example', controller().signal)).toMatchObject({ error: { code: 'BUSY' } });
  ctrl.abort();
  expect(await pending).toMatchObject({ error: { code: 'ABORTED' } });
  const next = adapter.readOlder('example', controller().signal);
  history.pushState({}, '', '/c/other');
  window.dispatchEvent(new Event('popstate'));
  expect(await next).toMatchObject({ error: { code: 'CONVERSATION_CHANGED' } });
});

it('reveals only the exact stable ID and requires intersection with the scrolling viewport', async () => {
  const a = turn('a','same'), b = turn('b','same');
  thread().append(a,b);
  const target = b.firstElementChild!;
  const rect = vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(new DOMRect(0,50,200,30));
  const scroll = vi.spyOn(target, 'scrollIntoView').mockImplementation(() => {});
  const adapter = createChatGPTAdapter(document);
  const ref = { conversationId: 'example', messageId: 'b' };
  expect(await adapter.reveal(ref)).toEqual({ ok: true, value: undefined });
  expect(scroll).toHaveBeenCalledOnce();
  thread().style.overflowY = 'auto';
  vi.spyOn(thread(), 'getBoundingClientRect').mockReturnValue(new DOMRect(0,100,220,100));
  rect.mockReturnValue(new DOMRect(0,30,200,30));
  expect(await adapter.reveal(ref)).toMatchObject({ error: { code: 'NOT_RENDERED' } });
  b.remove();
  expect(await adapter.reveal(ref)).toMatchObject({ error: { code: 'NOT_RENDERED' } });
  expect(await adapter.reveal({ ...ref, conversationId: 'other' })).toMatchObject({ error: { code: 'CONVERSATION_CHANGED' } });
});
