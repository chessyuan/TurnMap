import { captureToRepository } from '../content/extraction/capture';
import type { ChatGPTAdapter, ConversationSnapshot, IndexStatus, IndexSummary, MessageRef, MessageRepository, NavigationService } from '../shared';
import { failure } from './protocol';

function summary(index: IndexSummary): IndexSummary {
  const { conversationId, revision, messageCount, historyStartReached } = index;
  return { conversationId, revision, messageCount, historyStartReached };
}

// This check precedes reveal's own deadline. A worker that never acknowledges
// cancellation must not leave the rail busy or move the page after a later click.
async function confirmMessage(repository: Pick<MessageRepository, 'getMessage'>, target: MessageRef, active: AbortSignal) {
  const timeout = new AbortController();
  const signal = AbortSignal.any([active, timeout.signal]);
  const unavailable = failure('UNAVAILABLE', 'Message confirmation timed out.');
  const interrupted = new Promise<typeof unavailable>(resolve => {
    signal.addEventListener('abort', () => resolve(unavailable), { once: true });
  });
  const timer = setTimeout(() => timeout.abort(), 2000);
  try { return await Promise.race([repository.getMessage(target, signal), interrupted]); }
  finally { clearTimeout(timer); }
}

export function createNavigation(
  id: string, adapter: ChatGPTAdapter, repository: Pick<MessageRepository, 'applySnapshot' | 'getIndex' | 'getMessage'>,
  knownTarget?: (target: MessageRef) => boolean, liveCapture: Pick<MessageRepository, 'applySnapshot'> = repository,
  onObserved?: (snapshot: ConversationSnapshot) => void,
): NavigationService {
  let capturing = false;
  let loading = false;
  let jump: AbortController | undefined;
  const changed = () => failure('CONVERSATION_CHANGED', 'The active conversation changed.');
  return {
    ...(adapter.messageLink && { messageLink: adapter.messageLink.bind(adapter) }),
    ...(adapter.supportsHeadingTargets && { supportsHeadingTargets: true }),
    ...(adapter.watchReading && { watchReading: adapter.watchReading.bind(adapter) }),
    async capture(conversationId, signal) {
      if (conversationId !== id) return changed();
      if (capturing) return failure('BUSY', 'Capture already running.');
      capturing = true;
      try { return await captureToRepository(adapter, liveCapture, id, signal, () => {}, onObserved); }
      finally { capturing = false; }
    },
    async locate(target, signal) {
      if (target.conversationId !== id) return changed();
      const cancelled = () => failure('ABORTED', 'Navigation cancelled.');
      if (signal?.aborted) return cancelled();
      jump?.abort();
      const request = jump = new AbortController();
      const active = signal ? AbortSignal.any([signal, request.signal]) : request.signal;
      try {
        const page = await adapter.currentConversation(active);
        if (active.aborted) return cancelled();
        if (!page.ok) return page;
        if (page.value?.conversationId !== id) return changed();
        if (!knownTarget?.(target)) {
          const message = await confirmMessage(repository, target, active);
          if (active.aborted) return cancelled();
          if (!message.ok) return message;
          if (!message.value) return failure('NOT_FOUND', 'This message is not indexed.');
        }
        if (target.headingId && !adapter.supportsHeadingTargets) return failure('NOT_RENDERED', 'Heading navigation is unavailable.');
        return await adapter.reveal(target, active);
      } finally {
        if (jump === request) jump = undefined;
      }
    },
    async *backfill({ conversationId, maxSteps }, signal): AsyncGenerator<IndexStatus> {
      let steps = 0;
      let index: IndexSummary | null = null;
      const progress = () => ({ conversationId, steps, index });
      if (signal.aborted) { yield { ...progress(), phase: 'cancelled' }; return; }
      if (conversationId !== id || !Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > 100 || loading) {
        const error = conversationId !== id ? changed().error : loading
          ? failure('BUSY', 'History is already loading.').error : failure('INVALID_INPUT', 'Invalid step limit.').error;
        yield { ...progress(), phase: 'failed', error };
        return;
      }
      loading = true;
      const boundaries = new Set<string>();
      try {
        const current = await repository.getIndex(id, signal);
        if (!current.ok) {
          yield signal.aborted ? { ...progress(), phase: 'cancelled' } : { ...progress(), phase: 'failed', error: current.error };
          return;
        }
        index = current.value && summary(current.value);
        while (!signal.aborted) {
          const active = await adapter.currentConversation(signal);
          if (signal.aborted) break;
          if (!active.ok || active.value?.conversationId !== id) {
            yield { ...progress(), phase: 'failed', error: active.ok ? changed().error : active.error };
            return;
          }
          if (index?.historyStartReached) {
            yield { ...progress(), phase: 'complete', index: { ...index, historyStartReached: true } };
            return;
          }
          if (steps >= maxSteps) { yield { ...progress(), phase: 'partial', reason: 'step-limit' }; return; }
          yield { ...progress(), phase: 'running' };
          if (signal.aborted) break;
          const older = await adapter.readOlder(id, signal);
          if (signal.aborted) break;
          if (!older.ok) { yield { ...progress(), phase: 'failed', error: older.error }; return; }
          steps++;
          if (older.value.kind === 'stalled') { yield { ...progress(), phase: 'partial', reason: 'stalled' }; return; }
          const snapshot = older.value.snapshot;
          if (snapshot.metadata.conversationId !== id) {
            yield { ...progress(), phase: 'failed', error: changed().error };
            return;
          }
          const written = await repository.applySnapshot(snapshot, signal);
          if (!written.ok) {
            if (signal.aborted) break;
            yield { ...progress(), phase: 'failed', error: written.error }; return;
          }
          index = summary(written.value);
          const first = snapshot.messages[0]?.messageId;
          if (!index.historyStartReached && (!first || boundaries.has(first))) {
            yield { ...progress(), phase: 'partial', reason: 'stalled' };
            return;
          }
          if (first) boundaries.add(first);
        }
        yield { ...progress(), phase: 'cancelled' };
      } finally { loading = false; }
    },
  };
}
