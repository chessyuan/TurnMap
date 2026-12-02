export type ConversationId = string;
export type MessageId = string;
export type MessageRole = 'user' | 'assistant';

export interface MessageRef {
  readonly conversationId: ConversationId;
  readonly messageId: MessageId;
  /** Present only when the target is a heading inside the message. */
  readonly headingId?: string;
}

export interface MessageHeading {
  readonly id: string;
  readonly level: 1 | 2 | 3 | 4 | 5 | 6;
  readonly text: string;
}

export interface ConversationMessage extends MessageRef {
  readonly role: MessageRole;
  readonly text: string;
  readonly state: 'streaming' | 'final' | 'unknown';
  readonly headings?: readonly MessageHeading[];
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
  /** A native version change lost every positional anchor. Requests current-path verification only. */
  readonly branchCheck?: { readonly previousMessageId: MessageId };
  /** Observed alternatives at a fork, or a verified path repairing a previous index. The new witness is in messages. */
  readonly branchSwitch?: {
    readonly previousMessageId: MessageId;
    readonly nextMessageId: MessageId;
    /** Verified immediate predecessor in the public message chain; null identifies its root. */
    readonly predecessorId?: MessageId | null;
    /** Complete first-party root-to-tip public IDs, revalidated against the mounted branch during cache repair. */
    readonly verifiedPath?: readonly MessageId[];
  };
  readonly placement:
    | { readonly kind: 'overlap' }
    | { readonly kind: 'before' | 'after'; readonly anchorId: MessageId };
  readonly historyStartReached: boolean;
}

export interface Bookmark extends MessageRef {
  readonly note: string;
  readonly tags?: readonly string[];
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface NavigationItem extends MessageRef {
  readonly role: MessageRole;
  readonly preview: string;
  readonly bookmark: Bookmark | null;
  readonly headings?: readonly MessageHeading[];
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
  /** Saved targets on this active branch, including individual headings, in this revision. */
  readonly bookmarks?: readonly Bookmark[];
  /** Display order is the order of this array. */
  readonly topics?: readonly TopicGroup[];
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
  readonly category?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}
