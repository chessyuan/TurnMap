import type { Result } from '../../shared';
import type { ConversationRow } from './records';
import { stores } from './schema';
import { DataError, get, requireFound, requireInput, transact, validId } from './transaction';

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
    this.channel.onmessage = ({ data }) => { if (validId(data)) this.events.dispatchEvent(new Event('id/' + data)); };
    db.addEventListener('versionchange', () => this.close());
    db.addEventListener('close', () => this.close());
  }

  read<T>(scope: string[], signal: AbortSignal | undefined, work: (tx: IDBTransaction) => Promise<T>) {
    return transact(this.db, scope, 'readonly', signal, work);
  }

  async write<T>(id: string, signal: AbortSignal | undefined,
    work: (tx: IDBTransaction) => Promise<{ value: T; changed: boolean }>): Promise<Result<T>> {
    const result = await transact(this.db, stores, 'readwrite', signal, async (tx) => {
      requireInput(validId(id), 'Invalid conversation ID.');
      return work(tx);
    });
    if (!result.ok) return result;
    if (result.value.changed && !this.closed) {
      this.events.dispatchEvent(new Event('id/' + id));
      this.channel.postMessage(id);
    }
    return { ok: true, value: result.value.value };
  }

  listen(id: string, notify: () => void) {
    this.events.addEventListener('id/' + id, notify);
    this.events.addEventListener('close', notify);
    return () => {
      this.events.removeEventListener('id/' + id, notify);
      this.events.removeEventListener('close', notify);
    };
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
    this.channel.close();
    this.events.dispatchEvent(new Event('close'));
  }
}
