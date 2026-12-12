import type { ConversationMessage, ConversationMetadata, IndexSummary, MessageRole, PromptTemplate } from './models';
import type { MessageRepository, SearchService } from './ports';
import type { Result } from './result';

export interface TurnMapSettings {
  readonly theme: 'auto' | 'light' | 'dark';
  readonly side: 'left' | 'right';
  readonly messageRole: 'all' | MessageRole;
  readonly railVisible: boolean;
  readonly searchButtonVisible: boolean;
  readonly density: 'compact' | 'standard' | 'comfortable';
  readonly previewEnabled: boolean;
  readonly previewLength: 'short' | 'standard' | 'long';
  /** User turns requested per batch in the conversation rail, from 1 to 100. */
  readonly directoryBatchSize: number;
  /** Recheck the visible conversation's recent turns without moving the reading position. */
  readonly silentDirectoryRefresh: boolean;
  /** Empty disables the shortcut. Other values are normalized modifier chords. */
  readonly openSearchShortcut: string;
  readonly openSettingsShortcut: string;
}

export interface PromptDraft {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly category: string;
  /** Null creates a new ID. An edit must match the committed timestamp. */
  readonly expectedUpdatedAt: number | null;
}

export interface StorageUsage {
  readonly conversationCount: number;
  readonly messageCount: number;
  readonly bookmarkCount: number;
  readonly promptCount: number;
  readonly usageBytes: number | null;
  readonly quotaBytes: number | null;
}

export interface IndexCoverage extends IndexSummary {
  readonly generation: string;
  readonly loadedCount: number;
  readonly indexedCount: number;
  readonly pendingCount: number;
  readonly failedCount: number;
}

/** Public user and assistant messages on the verified root-to-current branch. */
export interface HistoryTranscript {
  readonly metadata: ConversationMetadata;
  readonly messages: readonly ConversationMessage[];
  readonly source: 'account' | 'archive';
  /** Visible non-text elements that could only be represented by a placeholder. */
  readonly omittedParts: number;
}

/** A live catalog may contain usable targets even if an individual source stopped early. */
export interface HistoryCatalog {
  readonly conversations: readonly ConversationMetadata[];
  /** Empty only when all available account listings reached a normal end. */
  readonly warnings: readonly string[];
}

export interface ConversationHistorySource {
  list(signal: AbortSignal): Promise<Result<readonly ConversationMetadata[]>>;
  /** Returns verified identities with any source-specific coverage warnings. */
  listCatalog?(signal: AbortSignal): Promise<Result<HistoryCatalog>>;
  read(conversationId: string, signal: AbortSignal, source?: HistoryTranscript['source']): Promise<Result<HistoryTranscript>>;
  /** Imported files stay available in this options tab independently of the online catalog. */
  listFiles?(): readonly ConversationMetadata[];
  /** User-selected ChatGPT export archives or extracted conversation JSON files. */
  loadFiles?(files: readonly File[], signal: AbortSignal): Promise<Result<number>>;
}

export interface FeatureDataService extends Pick<MessageRepository, 'getIndex' | 'getMessage' | 'readMessages'>, SearchService {
  /** Supplied by the options page. The database remains the local index. */
  readonly history?: ConversationHistorySource;
  getSettings(signal?: AbortSignal): Promise<Result<TurnMapSettings>>;
  updateSettings(patch: Partial<TurnMapSettings>, signal?: AbortSignal): Promise<Result<TurnMapSettings>>;
  resetSettings(signal?: AbortSignal): Promise<Result<TurnMapSettings>>;
  watchSettings(signal: AbortSignal): AsyncIterable<Result<TurnMapSettings>>;
  listConversations(signal?: AbortSignal): Promise<Result<readonly ConversationMetadata[]>>;
  getCoverage(id: string, signal?: AbortSignal): Promise<Result<IndexCoverage>>;
  listProfileTemplates(signal?: AbortSignal): Promise<Result<readonly PromptTemplate[]>>;
  saveProfileTemplate(draft: PromptDraft, signal?: AbortSignal): Promise<Result<PromptTemplate>>;
  removeProfileTemplate(id: string, expectedUpdatedAt: number, signal?: AbortSignal): Promise<Result<void>>;
  getDataUsage(signal?: AbortSignal): Promise<Result<StorageUsage>>;
  clearIndexes(conversationId: string | null, signal?: AbortSignal): Promise<Result<void>>;
  clearBookmarks(signal?: AbortSignal): Promise<Result<void>>;
}

export type FeatureSection = 'settings' | 'export' | 'prompts' | 'data';
export interface FeatureContext {
  readonly conversationId?: string;
  readonly query?: string;
  readonly role?: MessageRole;
}

export interface PanelController {
  setPreferences(settings: TurnMapSettings): void;
  openSearch(): void;
}
