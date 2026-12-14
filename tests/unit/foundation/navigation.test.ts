import { expect, it, vi } from 'vitest';
import { createNavigation } from '../../../src/entrypoints/navigation';
import type { ChatGPTAdapter, ConversationIndex, IndexStatus, MessageRepository } from '../../../src/shared';

const id = 'first';
const metadata = { conversationId: id, title: null, url: 'https://chatgpt.com/c/first' };
const index: ConversationIndex = { conversationId: id, metadata, revision: 1, messageCount: 0, historyStartReached: false, items: [] };

function session() {
  const adapter = {
    currentConversation: vi.fn<ChatGPTAdapter['currentConversation']>().mockResolvedValue({ ok: true, value: metadata }),
    readOlder: vi.fn<ChatGPTAdapter['readOlder']>().mockResolvedValue({ ok: true, value: { kind: 'stalled' } }),
    reveal: vi.fn<ChatGPTAdapter['reveal']>(),
    observe: vi.fn<ChatGPTAdapter['observe']>(),
  };
  const repository = {
    getIndex: vi.fn<MessageRepository['getIndex']>().mockResolvedValue({ ok: true, value: index }),
    getMessage: vi.fn<MessageRepository['getMessage']>(),
    applySnapshot: vi.fn<MessageRepository['applySnapshot']>(),
  };
  return { adapter, repository, navigation: createNavigation(id, adapter, repository) };
}

async function collect(stream: AsyncIterable<IndexStatus>) {
  const events: IndexStatus[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

it('only the latest locate may move the page even if an earlier repository read completes late', async () => {
  const { navigation, adapter, repository } = session();
  const message = (messageId: string) => ({ conversationId: id, messageId, role: 'user' as const, text: '继续', state: 'final' as const });
  let resume!: () => void;
  repository.getMessage.mockImplementation(async ref => {
    if (ref.messageId === 'old') await new Promise<void>(resolve => { resume = resolve; });
    return { ok: true, value: message(ref.messageId) };
  });
  adapter.reveal.mockResolvedValue({ ok: true, value: undefined });
  const old = navigation.locate(message('old'));
  await vi.waitFor(() => expect(resume).toBeTypeOf('function'));
  expect((await navigation.locate(message('new'))).ok).toBe(true);
  resume();
  expect(await old).toMatchObject({ error: { code: 'ABORTED' } });
  expect(adapter.reveal.mock.calls.map(([ref]) => ref.messageId)).toEqual(['new']);
});

it('bounds a worker preflight that never replies and releases the next click', async () => {
  vi.useFakeTimers();
  try {
    const { navigation, adapter, repository } = session();
    repository.getMessage.mockImplementationOnce(() => new Promise(() => {})).mockResolvedValueOnce({ ok: true,
      value: { conversationId: id, messageId: 'new', role: 'user', text: '继续', state: 'final' } });
    adapter.reveal.mockResolvedValue({ ok: true, value: undefined });
    const finished = vi.fn();
    void navigation.locate({ conversationId: id, messageId: 'old' }).then(finished);
    await vi.advanceTimersByTimeAsync(3000);
    expect(finished).toHaveBeenCalledWith(expect.objectContaining({ ok: false }));
    expect(repository.getMessage.mock.calls[0]![1]?.aborted).toBe(true);
    expect(await navigation.locate({ conversationId: id, messageId: 'new' })).toMatchObject({ ok: true });
    expect(adapter.reveal.mock.calls.map(([ref]) => ref.messageId)).toEqual(['new']);
  } finally { vi.useRealTimers(); }
});

it('ends a second history run as busy and releases the first on cancellation', async () => {
  const { adapter, navigation } = session();
  const ctrl = new AbortController();
  const load = () => navigation.backfill({ conversationId: id, maxSteps: 2 }, ctrl.signal);
  const first = load()[Symbol.asyncIterator]();
  expect((await first.next()).value).toMatchObject({ phase: 'running', steps: 0 });
  expect(await collect(load())).toMatchObject([{ phase: 'failed', error: { code: 'BUSY' } }]);
  ctrl.abort();
  expect((await first.next()).value).toMatchObject({ phase: 'cancelled', steps: 0 });
  expect((await first.next()).done).toBe(true);
  expect(adapter.readOlder).not.toHaveBeenCalled();
  const next = await collect(navigation.backfill({ conversationId: id, maxSteps: 1 }, new AbortController().signal));
  expect(next.at(-1)).toMatchObject({ phase: 'partial', reason: 'stalled', steps: 1 });
});

it('checks the current route even when the cached index already reached the start', async () => {
  const { adapter, repository, navigation } = session();
  repository.getIndex.mockResolvedValue({ ok: true, value: { ...index, historyStartReached: true } });
  adapter.currentConversation.mockResolvedValue({ ok: true, value: { ...metadata, conversationId: 'other' } });
  const events = await collect(navigation.backfill({ conversationId: id, maxSteps: 1 }, new AbortController().signal));
  expect(events).toMatchObject([{ phase: 'failed', error: { code: 'CONVERSATION_CHANGED' } }]);
  expect(adapter.readOlder).not.toHaveBeenCalled();
});

it('does not store an earlier window from another conversation', async () => {
  const { adapter, repository, navigation } = session();
  adapter.readOlder.mockResolvedValue({ ok: true, value: { kind: 'snapshot', snapshot: {
    metadata: { ...metadata, conversationId: 'other' }, observedAt: 1, messages: [],
    placement: { kind: 'overlap' }, historyStartReached: true,
  } } });
  const events = await collect(navigation.backfill({ conversationId: id, maxSteps: 1 }, new AbortController().signal));
  expect(events.at(-1)).toMatchObject({ phase: 'failed', steps: 1, error: { code: 'CONVERSATION_CHANGED' } });
  expect(repository.applySnapshot).not.toHaveBeenCalled();
});
