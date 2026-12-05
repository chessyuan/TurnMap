import type {
  Bookmark, ConversationId, ConversationIndex, ConversationMessage, ConversationMetadata,
  ConversationSnapshot, IndexSummary, MessageRef, MessageRole, NavigationItem,
} from './models';
import type { Result, TurnMapError } from './result';
import type { FeatureContext, FeatureSection, PanelController } from './features';

export type HistoryStep =
  | { readonly kind: 'snapshot'; readonly snapshot: ConversationSnapshot }
  | { readonly kind: 'stalled' };

/** A tab-local window of verified messages on the currently selected ChatGPT branch. */
export interface TurnDirectory {
  readonly items: readonly NavigationItem[];
  readonly hasMore: boolean;
  readonly loading: boolean;
  readonly error: string | null;
  readonly batchSize: number;
  messagesWith(local: readonly NavigationItem[]): readonly NavigationItem[];
  loadMore(): void;
  subscribe(listener: () => void): () => void;
}

export interface ReadingNavigation {
  /** First-party URL for the containing message on the current conversation surface. */
  messageLink?(target: MessageRef): string | null;
  /** Only advertise when reveal/locate verifies the exact requested heading. */
  readonly supportsHeadingTargets?: true;
  watchReading?(conversationId: ConversationId, signal: AbortSignal): AsyncIterable<Result<MessageRef | null>>;
}

export interface ChatGPTAdapter extends ReadingNavigation {
  currentConversation(signal?: AbortSignal): Promise<Result<ConversationMetadata | null>>;
  /** onObserved delivers this observation's live DOM window before the consumer waits for persistence. */
  observe(conversationId: ConversationId, signal: AbortSignal,
    onObserved?: (snapshot: ConversationSnapshot) => void): AsyncIterable<Result<ConversationSnapshot>>;
  readOlder(conversationId: ConversationId, signal: AbortSignal): Promise<Result<HistoryStep>>;
  reveal(target: MessageRef, signal?: AbortSignal): Promise<Result<void>>;
}

export interface MessagePageRequest {
  readonly conversationId: ConversationId;
  readonly limit: number;
  readonly cursor?: string;
}

export interface MessagePage extends IndexSummary {
  readonly messages: readonly ConversationMessage[];
  readonly nextCursor: string | null;
}

/** Omitted fields retain their committed values. An empty tags array clears all tags. */
export type BookmarkUpdate =
  | { readonly note: string; readonly tags?: readonly string[] }
  | { readonly note?: string; readonly tags: readonly string[] };

export interface MessageRepository {
  applySnapshot(snapshot: ConversationSnapshot, signal?: AbortSignal): Promise<Result<IndexSummary>>;
  getIndex(conversationId: ConversationId, signal?: AbortSignal): Promise<Result<ConversationIndex | null>>;
  watchIndex(conversationId: ConversationId, signal: AbortSignal): AsyncIterable<Result<ConversationIndex | null>>;
  getMessage(target: MessageRef, signal?: AbortSignal): Promise<Result<ConversationMessage | null>>;
  readMessages(request: MessagePageRequest, signal?: AbortSignal): Promise<Result<MessagePage>>;
  putBookmark(target: MessageRef, note: string, signal?: AbortSignal): Promise<Result<Bookmark>>;
  removeBookmark(target: MessageRef, signal?: AbortSignal): Promise<Result<void>>;
  putBookmarkDetails?(target: MessageRef, update: BookmarkUpdate, signal?: AbortSignal): Promise<Result<Bookmark>>;
  renameTopic?(conversationId: ConversationId, topicId: string, title: string, signal?: AbortSignal): Promise<Result<IndexSummary>>;
  reorderTopics?(conversationId: ConversationId, topicIds: readonly string[], expectedRevision: number, signal?: AbortSignal): Promise<Result<IndexSummary>>;
}

export interface SearchQuery extends MessagePageRequest {
  readonly text: string;
  readonly role?: MessageRole;
}

export interface SearchHit extends MessageRef {
  readonly role: MessageRole;
  /** One-based position in the indexed conversation at SearchPage.revision. */
  readonly ordinal?: number;
  readonly excerpt: string;
  /** Half-open UTF-16 offsets in excerpt. */
  readonly ranges: readonly { readonly start: number; readonly end: number }[];
}

export interface SearchPage extends IndexSummary {
  readonly hits: readonly SearchHit[];
  readonly nextCursor: string | null;
}

export interface SearchService {
  search(query: SearchQuery, signal?: AbortSignal): Promise<Result<SearchPage>>;
}

export interface BackfillRequest {
  readonly conversationId: ConversationId;
  readonly maxSteps: number;
}

interface BackfillProgress {
  readonly conversationId: ConversationId;
  readonly steps: number;
  readonly index: IndexSummary | null;
}

export type IndexStatus = BackfillProgress & (
  | { readonly phase: 'running' }
  | { readonly phase: 'complete'; readonly index: IndexSummary & { readonly historyStartReached: true } }
  | { readonly phase: 'partial'; readonly reason: 'step-limit' | 'stalled' }
  | { readonly phase: 'cancelled' }
  | { readonly phase: 'failed'; readonly error: TurnMapError }
);

export interface NavigationService extends ReadingNavigation {
  capture(conversationId: ConversationId, signal: AbortSignal): Promise<Result<void>>;
  locate(target: MessageRef, signal?: AbortSignal): Promise<Result<void>>;
  backfill(request: BackfillRequest, signal: AbortSignal): AsyncIterable<IndexStatus>;
}

export interface PanelServices {
  readonly openOptions?: (section: FeatureSection, context: FeatureContext) => Promise<Result<void>>;
  readonly repository: Pick<MessageRepository,
    'watchIndex' | 'putBookmark' | 'removeBookmark' | 'putBookmarkDetails' | 'renameTopic' | 'reorderTopics'>;
  readonly navigation: Pick<NavigationService, 'locate' | 'backfill' | keyof ReadingNavigation>;
  readonly search: SearchService;
}

export type MountPanel = (
  root: ShadowRoot, conversationId: ConversationId, services: PanelServices, signal: AbortSignal,
) => void | PanelController;
