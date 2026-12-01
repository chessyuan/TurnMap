export type ErrorCode =
  | 'INVALID_INPUT'
  | 'UNSUPPORTED_PAGE'
  | 'CONVERSATION_CHANGED'
  | 'ADAPTER_UNAVAILABLE'
  | 'NOT_FOUND'
  | 'NOT_RENDERED'
  | 'ORDER_CONFLICT'
  | 'STALE_CURSOR'
  | 'BUSY'
  | 'ABORTED'
  | 'UNAVAILABLE'
  | 'STORAGE_BLOCKED'
  | 'QUOTA_EXCEEDED'
  | 'STORAGE_FAILED';

export interface TurnMapError {
  readonly code: ErrorCode;
  readonly message: string;
}

export type Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: TurnMapError };
