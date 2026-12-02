import type { ConversationMetadata, IndexSummary, MessageRole, PromptTemplate } from './models';
import type { MessageRepository, SearchService } from './ports';
import type { Result } from './result';

export interface TurnMapSettings {
  readonly theme: 'auto' | 'light' | 'dark';
  readonly side: 'left' | 'right';
  readonly messageRole: 'all' | MessageRole;
  readonly railVisible: boolean;
  readonly density: 'compact' | 'standard' | 'comfortable';
  readonly previewEnabled: boolean;
  readonly previewLength: 'short' | 'standard' | 'long';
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

export interface FeatureDataService extends Pick<MessageRepository, 'getIndex' | 'getMessage' | 'readMessages'>, SearchService {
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
