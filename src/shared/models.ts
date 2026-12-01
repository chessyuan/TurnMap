export type ConversationId = string;
export type MessageId = string;
export type MessageRole = 'user' | 'assistant';

export interface MessageRef {
  readonly conversationId: ConversationId;
  readonly messageId: MessageId;
}

export interface ConversationMessage extends MessageRef {
  readonly role: MessageRole;
  readonly text: string;
  readonly state: 'streaming' | 'final' | 'unknown';
}

export interface ConversationMetadata {
  readonly conversationId: ConversationId;
  readonly url: string;
  readonly title: string | null;
}

/** An observed window in oldest-first order. A missing DOM node is not a deletion. */
export interface ConversationSnapshot {
  readonly metadata: ConversationMetadata;
  readonly observedAt: number;
  readonly messages: readonly ConversationMessage[];
  readonly placement:
    | { readonly kind: 'overlap' }
    | { readonly kind: 'before' | 'after'; readonly anchorId: MessageId };
  readonly historyStartReached: boolean;
}

export interface Bookmark extends MessageRef {
  readonly note: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface NavigationItem extends MessageRef {
  readonly role: MessageRole;
  readonly preview: string;
  readonly bookmark: Bookmark | null;
}

export interface IndexSummary {
  readonly conversationId: ConversationId;
  readonly revision: number;
  readonly messageCount: number;
  readonly historyStartReached: boolean;
}

export interface ConversationIndex extends IndexSummary {
  readonly metadata: ConversationMetadata;
  readonly items: readonly NavigationItem[];
}

export interface TopicGroup {
  readonly conversationId: ConversationId;
  readonly id: string;
  readonly title: string;
  readonly messageIds: readonly MessageId[];
}

export interface PromptTemplate {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}
