import type { ChatGPTAdapter, ConversationId, IndexSummary, MessageRepository, Result } from '../../shared';

/** Drain public windows in order, reporting only counts acknowledged by the repository. */
export async function captureToRepository(
  adapter: Pick<ChatGPTAdapter, 'observe'>,
  repository: Pick<MessageRepository, 'applySnapshot'>,
  conversationId: ConversationId,
  signal: AbortSignal,
  onCommit: (index: IndexSummary) => void,
): Promise<Result<void>> {
  for await (const batch of adapter.observe(conversationId, signal)) {
    if (!batch.ok) return batch;
    if (signal.aborted) return { ok: false, error: { code: 'ABORTED', message: 'Capture cancelled.' } };
    const committed = await repository.applySnapshot(batch.value, signal);
    if (!committed.ok) return committed;
    onCommit(committed.value);
  }
  return { ok: true, value: undefined };
}
