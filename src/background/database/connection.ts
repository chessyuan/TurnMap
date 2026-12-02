import type { Result } from '../../shared';
import type { ConversationRow } from './records';
import { stores } from './schema';
import { aborted, DataError, failure, get, requireFound, requireInput, transact, validId } from './transaction';

export const outcome = <T>(value: T, changed = false) => ({ value, changed });

export async function conversation(tx: IDBTransaction, id: string) {
  requireInput(validId(id), 'Invalid conversation ID.');
  return requireFound(await get<ConversationRow>(tx, 'conversations', id));
}

export function touch(tx: IDBTransaction, row: ConversationRow) {
  row.revision++;
  tx.objectStore('conversations').put(row);
}

export function pageOffset(cursor: string | undefined, identity: string, row: ConversationRow): number {
  if (cursor === undefined) return 0;
  let parts: unknown;
  try { parts = JSON.parse(cursor); } catch { /* validated below */ }
  requireInput(Array.isArray(parts) && parts.length === 4 && parts[0] === identity &&
    typeof parts[1] === 'string' && Number.isSafeInteger(parts[2]) &&
    Number.isSafeInteger(parts[3]) && parts[3] >= 0, 'Invalid page cursor.');
  if (parts[1] !== row.epoch || parts[2] !== row.revision) throw new DataError('STALE_CURSOR', 'Index revision changed.');
  return parts[3] as number;
}

export function pageCursor(identity: string, row: ConversationRow, offset: number) {
  return JSON.stringify([identity, row.epoch, row.revision, offset]);
}

export class Connection {
  private readonly events = new EventTarget();
  private readonly channel: BroadcastChannel;
  closed = false;

  constructor(readonly db: IDBDatabase) {
    this.channel = new BroadcastChannel('turnmap/revisions/' + db.name);
    this.channel.onmessage = ({ data }) => {
      if (data === null || validId(data)) this.received(data);
    };
    db.addEventListener('versionchange', () => this.close());
    db.addEventListener('close', () => this.close());
  }

  read<T>(scope: string[], signal: AbortSignal | undefined, work: (tx: IDBTransaction) => Promise<T>) {
    return transact(this.db, scope, 'readonly', signal, work);
  }

  private received(key: string | null) {
    this.events.dispatchEvent(new Event(key === null ? 'settings' : 'id/' + key));
  }

  /** Queue notices in the transaction and publish each affected scope only after commit. */
  async commit<T>(scope: string[], signal: AbortSignal | undefined,
    work: (tx: IDBTransaction, changed: Set<string | null>) => Promise<T>): Promise<Result<T>> {
    const changed = new Set<string | null>();
    const result = await transact(this.db, scope, 'readwrite', signal, tx => work(tx, changed));
    if (result.ok && !this.closed) {
      for (const key of changed) {
        this.received(key);
        this.channel.postMessage(key);
      }
    }
    return result;
  }

  write<T>(id: string, signal: AbortSignal | undefined,
    work: (tx: IDBTransaction) => Promise<{ value: T; changed: boolean }>): Promise<Result<T>> {
    return this.commit(stores, signal, async (tx, changed) => {
      requireInput(validId(id), 'Invalid conversation ID.');
      const result = await work(tx);
      if (result.changed) changed.add(id);
      return result.value;
    });
  }

  async *observe<T>(key: string | null, signal: AbortSignal,
    read: () => Promise<Result<T>>): AsyncGenerator<Result<T>> {
    const event = key === null ? 'settings' : 'id/' + key;
    let dirty = true, wake: (() => void) | undefined;
    const notify = () => { dirty = true; wake?.(); };
    this.events.addEventListener(event, notify);
    this.events.addEventListener('close', notify);
    signal.addEventListener('abort', notify);
    try {
      while (!signal.aborted && !this.closed) {
        if (!dirty) await new Promise<void>(resolve => { wake = resolve; });
        wake = undefined;
        if (signal.aborted || this.closed) break;
        dirty = false;
        const result = await read();
        yield result;
        if (!result.ok) return;
      }
      yield { ok: false, error: signal.aborted ? failure(aborted()) : { code: 'UNAVAILABLE', message: 'Connection closed.' } };
    } finally {
      this.events.removeEventListener(event, notify);
      this.events.removeEventListener('close', notify);
      signal.removeEventListener('abort', notify);
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
    this.channel.close();
    this.events.dispatchEvent(new Event('close'));
  }
}
