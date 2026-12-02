import type { ChatGPTAdapter, ConversationId, IndexSummary, MessageRepository, Result } from '../../shared';

/** Drain public windows in order, reporting only counts acknowledged by the repository. */
export async function captureToRepository(
  adapter: Pick<ChatGPTAdapter, 'observe'>,
  repository: Pick<MessageRepository, 'applySnapshot'>,
  conversationId: ConversationId,
  signal: AbortSignal,
  onCommit: (index: IndexSummary) => void,
): Promise<Result<void>> {
  let rebind: boolean;
  do {
    rebind = false;
    let committedWindow = false;
    for await (const batch of adapter.observe(conversationId, signal)) {
      if (!batch.ok) {
        if (batch.error.code !== 'ORDER_CONFLICT' || !committedWindow) return batch;
        // A distant jump can leave this observer's entire window. Offer the new
        // window as an overlap; the repository checks it against persisted IDs.
        rebind = true;
        break;
      }
      if (signal.aborted) return { ok: false, error: { code: 'ABORTED', message: 'Capture cancelled.' } };
      const committed = await repository.applySnapshot(batch.value, signal);
      if (!committed.ok) return committed;
      committedWindow = true;
      onCommit(committed.value);
    }
  } while (rebind);
  return { ok: true, value: undefined };
}
