import type { ChatGPTAdapter, ConversationId, ConversationSnapshot, IndexSummary, MessageRepository, Result } from '../../shared';

/** Drain public windows in order, reporting only counts acknowledged by the repository. */
export async function captureToRepository(
  adapter: Pick<ChatGPTAdapter, 'observe'>,
  repository: Pick<MessageRepository, 'applySnapshot'>,
  conversationId: ConversationId,
  signal: AbortSignal,
  onCommit: (index: IndexSummary) => void,
  onObserved?: (snapshot: ConversationSnapshot) => void,
): Promise<Result<void>> {
  let rebind: boolean;
  do {
    rebind = false;
    let observedWindow = false;
    for await (const batch of adapter.observe(conversationId, signal, onObserved)) {
      if (!batch.ok) {
        if (batch.error.code !== 'ORDER_CONFLICT' || !observedWindow) return batch;
        // A distant jump can leave this observer's entire window. Offer the new
        // window as an overlap; the repository checks it against persisted IDs.
        rebind = true;
        break;
      }
      if (signal.aborted) return { ok: false, error: { code: 'ABORTED', message: 'Capture cancelled.' } };
      if (batch.value.messages.length) observedWindow = true;
      const committed = await repository.applySnapshot(batch.value, signal);
      if (!committed.ok) {
        // Leave an unplaceable window uncommitted. A later DOM change can
        // restore a known message and allow capture to resume in this chat.
        if (committed.error.code === 'ORDER_CONFLICT') continue;
        return committed;
      }
      onCommit(committed.value);
    }
  } while (rebind);
  return { ok: true, value: undefined };
}
