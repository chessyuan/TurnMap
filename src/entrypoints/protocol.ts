import type {
  Bookmark, BookmarkUpdate, ConversationIndex, ConversationMessage, ConversationSnapshot,
  ErrorCode, IndexSummary, MessagePage, MessagePageRequest, MessageRef, SearchPage, SearchQuery,
  TurnMapError, TurnMapSettings,
} from '../shared';

export const OPEN_DATABASE = 'turnmap/v1/open-database';
export const DATA_REQUEST = 'turnmap/v1/data';
export const CANCEL_REQUEST = 'turnmap/v1/cancel';
export const INDEX_PORT = 'turnmap/v1/index';
export const SETTINGS_PORT = 'turnmap/v1/settings';
export const OPEN_OPTIONS = 'turnmap/v1/open-options';
export const READ_CONTEXT = 'turnmap/v1/read-context';
export const HISTORY_PROBE = 'turnmap/v1/history-probe';
export const HISTORY_PORT = 'turnmap/v1/account-history';

export type HistoryCall = { method: 'list' | 'catalog' } | { method: 'read'; conversationId: string };

export interface DatabaseReady {
  version: number;
  bookmarkDetails: boolean;
  renameTopic: boolean;
  reorderTopics: boolean;
  settings?: TurnMapSettings;
}

/** JSON payload and success value for each internal Worker operation. */
export interface Operations {
  applySnapshot: [ConversationSnapshot, IndexSummary];
  finishCapture: [readonly ConversationSnapshot[], null];
  getIndex: [string, ConversationIndex | null];
  getMessage: [MessageRef, ConversationMessage | null];
  readMessages: [MessagePageRequest, MessagePage];
  search: [SearchQuery, SearchPage];
  putBookmark: [{ target: MessageRef; note: string }, Bookmark];
  putBookmarkDetails: [{ target: MessageRef; update: BookmarkUpdate }, Bookmark];
  removeBookmark: [MessageRef, null];
  renameTopic: [{ conversationId: string; topicId: string; title: string }, IndexSummary];
  reorderTopics: [{ conversationId: string; topicIds: readonly string[]; expectedRevision: number }, IndexSummary];
}

export type DataCall = {
  [K in keyof Operations]: { method: K; input: Operations[K][0] }
}[keyof Operations];

export const failure = (code: ErrorCode, message: string): { ok: false; error: TurnMapError } =>
  ({ ok: false, error: { code, message } });
