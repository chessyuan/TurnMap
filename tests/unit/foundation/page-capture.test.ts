import { expect, it, vi } from 'vitest';
import { pageCapture } from '../../../src/entrypoints/page-capture';
import type { ConversationSnapshot, MessageRepository } from '../../../src/shared';

function frame(time: number, ...ids: string[]): ConversationSnapshot {
  const conversationId = 'chat';
  return { observedAt: time, metadata: { conversationId, title: null, url: 'https://chatgpt.com/c/chat' },
    placement: { kind: 'overlap' }, historyStartReached: false,
    messages: ids.map(messageId => ({ conversationId, messageId, role: 'user', text: messageId, state: 'final' })) };
}

function setup() {
  const persist = vi.fn<MessageRepository['applySnapshot']>().mockResolvedValue({ ok: true, value: {
    conversationId: 'chat', revision: 1, historyStartReached: false, messageCount: 1,
  } });
  const send = vi.fn();
  return { capture: pageCapture(persist, vi.fn(), send), persist, send };
}

it('hands off unsettled windows in order, preserving the first placement and the newest body', async () => {
  const { capture, send } = setup();
  const oldest = frame(1, 'old');
  const first = { ...frame(2, 'new'), placement: { kind: 'after', anchorId: 'old' } } as const;
  const streamed = frame(3, 'new');
  const latest = { ...streamed, messages: [{ ...streamed.messages[0]!, text: 'updated body' }] };
  const next = frame(4, 'new', 'followup');
  for (const snapshot of [oldest, first, latest, next]) capture.observe(snapshot);
  await capture.applySnapshot(oldest);
  capture.finish();
  capture.finish();
  expect(send.mock.calls).toEqual([[[{ ...latest, placement: first.placement }, next]]]);
});

it('does not hand off a branch awaiting verification, even if an older write finishes', async () => {
  const { capture, send } = setup();
  const old = frame(1, 'old');
  capture.observe(old);
  capture.observe({ ...frame(2, 'new'), branchCheck: { previousMessageId: 'old' } });
  capture.observe(frame(3, 'new', 'followup'));
  await capture.applySnapshot(old);
  capture.finish();
  expect(send).not.toHaveBeenCalled();
});

it('only hands off new-branch windows following strong evidence or repository acknowledgement', async () => {
  for (const evidence of [false, true]) {
    const { capture, send } = setup();
    capture.observe({ ...frame(1, 'new'), branchCheck: { previousMessageId: 'old' } });
    capture.observe(frame(2, 'unverified'));
    const confirmed: ConversationSnapshot = { ...frame(3, 'new'),
      ...(evidence && { branchSwitch: { previousMessageId: 'old', nextMessageId: 'new' } }) };
    capture.observe(confirmed);
    if (!evidence) await capture.applySnapshot(confirmed);
    const next = frame(4, 'new', 'followup');
    capture.observe(next);
    capture.finish();
    expect(send).toHaveBeenCalledWith(evidence ? [confirmed, next] : [next]);
  }
});
