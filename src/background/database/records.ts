import type { Bookmark, ConversationMessage, ConversationMetadata, IndexSummary, MessageId } from '../../shared';
import type { SearchDocument } from '../../shared/indexing/document';

export type WorkState = 'pending' | 'indexed' | 'failed';
export type StoredMessage = ConversationMessage & { observedAt: number; indexState: WorkState;
  sourceFields?: SearchDocument['fields']; indexFields?: SearchDocument['fields'] };
export type TaggedBookmark = Bookmark & { readonly tags: readonly string[] };
export const allIndexesClearedAt = 'allIndexesClearedAt';

export function sameOrder(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

export interface ConversationRow extends ConversationMetadata {
  messageIds: MessageId[];
  topicOrder?: string[];
  revision: number;
  epoch: string;
  historyStartReached: boolean;
  titleObservedAt: number;
  urlObservedAt: number;
  titleKeys: string[][];
  authoritative?: { at: number; ids: string[] };
  clearedAt?: number;
}

export interface Counts {
  conversationId: string;
  pending: number;
  indexed: number;
  failed: number;
}

export function emptyCounts(conversationId: string): Counts {
  return { conversationId, pending: 0, indexed: 0, failed: 0 };
}

export function summary(row: ConversationRow): IndexSummary {
  return { conversationId: row.conversationId, revision: row.revision, messageCount: row.messageIds.length,
    historyStartReached: row.historyStartReached };
}

export function coverage(row: ConversationRow, counts: Counts) {
  const indexState = counts.failed > 0 ? 'failed' : counts.pending > 0 ? 'incomplete' : 'indexed';
  return { ...summary(row), generation: row.epoch, loadedCount: row.messageIds.length, indexedCount: counts.indexed,
    pendingCount: counts.pending, failedCount: counts.failed, indexState,
    history: row.historyStartReached ? 'start-reached' : 'unloaded',
    isComplete: row.historyStartReached && counts.pending === 0 && counts.failed === 0 } as const;
}

export type Coverage = ReturnType<typeof coverage>;

export function publicMessage({ conversationId, messageId, role, text, state, headings }: StoredMessage): ConversationMessage {
  return { conversationId, messageId, role, text, state, ...(headings === undefined ? {} : { headings }) };
}
