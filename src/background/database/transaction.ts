import type { ErrorCode, Result, TurnMapError } from '../../shared';

export class DataError extends Error {
  constructor(readonly code: ErrorCode, message: string) { super(message); }
}

export function requireInput(valid: unknown, message: string): asserts valid {
  if (!valid) throw new DataError('INVALID_INPUT', message);
}

export function validId(id: unknown): id is string {
  return typeof id === 'string' && id.trim().length > 0;
}

export function requireFound<T>(value: T | undefined): T {
  if (value === undefined) throw new DataError('NOT_FOUND', 'The requested record does not exist.');
  return value;
}

export function failure(error: unknown): TurnMapError {
  if (error instanceof DataError) return { code: error.code, message: error.message };
  const name = error instanceof Error || error instanceof DOMException ? error.name : '';
  if (name === 'QuotaExceededError') return { code: 'QUOTA_EXCEEDED', message: 'Storage quota exceeded.' };
  if (name === 'InvalidStateError') return { code: 'UNAVAILABLE', message: 'Database connection is closed.' };
  return { code: 'STORAGE_FAILED', message: 'The database operation failed.' };
}

export const aborted = (): DataError => new DataError('ABORTED', 'Operation cancelled.');

export function request<T>(operation: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    operation.onsuccess = () => resolve(operation.result);
    operation.onerror = () => reject(operation.error);
  });
}

export function visit<T extends IDBCursor>(opening: IDBRequest<T | null>, callback: (cursor: T) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const cursor = opening.result;
      if (!cursor) { resolve(); return; }
      try { callback(cursor); cursor.continue(); } catch (error) { reject(error); }
    };
  });
}

export function get<T>(tx: IDBTransaction, store: string, key: IDBValidKey): Promise<T | undefined> {
  return request(tx.objectStore(store).get(key));
}

export function scoped(conversationId: string, messageId?: string): IDBKeyRange {
  // The next key component is a string; array keys sort after strings.
  const prefix = messageId === undefined ? [conversationId] : [conversationId, messageId];
  return IDBKeyRange.bound(prefix, [...prefix, []]);
}

export async function transact<T>(db: IDBDatabase, stores: string[], mode: IDBTransactionMode,
  signal: AbortSignal | undefined, work: (tx: IDBTransaction) => Promise<T>): Promise<Result<T>> {
  if (signal?.aborted) return { ok: false, error: failure(aborted()) };
  let tx: IDBTransaction;
  try { tx = db.transaction(stores, mode); }
  catch (error) { return { ok: false, error: failure(error) }; }
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new DataError('STORAGE_FAILED', 'Transaction rolled back.'));
  });
  void done.catch(() => {});
  const abort = () => { try { tx.abort(); } catch { /* already committed or aborted */ } };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const value = await work(tx);
    await done;
    return { ok: true, value };
  } catch (error) {
    abort();
    await done.catch(() => {});
    return { ok: false, error: failure(signal?.aborted ? aborted() : tx.error ?? error) };
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}
