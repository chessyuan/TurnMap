import type { ConversationIndex, ConversationSnapshot, MessagePageRequest, MessageRef, MessageRepository, Result, SearchService } from '../../shared';
import { buildDocument } from '../../shared/indexing/document';
import { Connection, conversation, pageCursor, pageOffset } from './connection';
import { bookmarkView, library } from './library';
import { maintenance } from './maintenance';
import { publicMessage, summary, type ConversationRow, type StoredMessage, type TaggedBookmark } from './records';
import { searches } from './search';
import { openDatabase } from './schema';
import { ingest } from './snapshots';
import { aborted, failure, get, request, requireFound, requireInput, scoped, validId } from './transaction';

export { openDatabase, DATA_VERSION } from './schema';

/** Construct in the extension worker. The service owns db until close(). */
export function createDataService(db: IDBDatabase, analyze = buildDocument) {
  const io = new Connection(db);
  const projection = (id: string, signal?: AbortSignal) =>
    io.read(['conversations', 'messages', 'bookmarks'], signal, async (tx) => {
      requireInput(validId(id), 'Invalid conversation ID.');
      const row = await get<ConversationRow>(tx, 'conversations', id);
      if (!row) return null;
      const bookmarks: TaggedBookmark[] = await request(tx.objectStore('bookmarks').getAll(scoped(id)));
      const marks = new Map(bookmarks.map((mark) => [mark.messageId, bookmarkView(mark)]));
      const items = await Promise.all(row.messageIds.map(async (messageId) => {
        const msg = requireFound(await get<StoredMessage>(tx, 'messages', [id, messageId]));
        const normalized = msg.text.trim().replace(/\s+/gu, ' ');
        const preview = Array.from(normalized.slice(0, 241)).slice(0, 120).join('');
        return { conversationId: id, messageId, role: msg.role, preview, bookmark: marks.get(messageId) ?? null };
      }));
      return { epoch: row.epoch, index: { ...summary(row), metadata: { conversationId: id, url: row.url, title: row.title }, items } };
    });
  const getIndex: MessageRepository['getIndex'] = async (id, signal) => {
    const result = await projection(id, signal);
    return result.ok ? { ok: true, value: result.value?.index ?? null } : result;
  };

  async function* watchIndex(id: string, signal: AbortSignal): AsyncGenerator<Result<ConversationIndex | null>> {
    let dirty = true, wake: (() => void) | undefined;
    const notify = () => { dirty = true; wake?.(); };
    const cleanup = io.listen(id, notify);
    signal.addEventListener('abort', notify);
    let last: number | null | undefined;
    let epoch: string | undefined;
    try {
      while (!signal.aborted && !io.closed) {
        if (!dirty) await new Promise<void>((resolve) => { wake = resolve; });
        wake = undefined;
        if (signal.aborted || io.closed) break;
        dirty = false;
        const result = await projection(id, signal);
        if (!result.ok) { yield result; return; }
        const current = result.value?.index ?? null;
        if (epoch && result.value && epoch !== result.value.epoch) {
          last = null;
          yield { ok: true, value: null };
          if (signal.aborted || io.closed) break;
        }
        epoch = result.value?.epoch;
        const revision = current?.revision ?? null;
        if (revision !== last) { last = revision; yield { ok: true, value: current }; }
      }
      yield { ok: false, error: signal.aborted ? failure(aborted()) : { code: 'UNAVAILABLE', message: 'Connection closed.' } };
    } finally { cleanup(); signal.removeEventListener('abort', notify); }
  }

  const indexing = maintenance(io, analyze);
  const applySnapshot = (snapshot: ConversationSnapshot, signal?: AbortSignal) =>
    io.write(snapshot?.metadata?.conversationId, signal, (tx) => ingest(tx, snapshot));
  const service = {
    ...library(io), ...indexing, ...searches(io), applySnapshot,
    async ingestAndIndex(snapshot: ConversationSnapshot, signal?: AbortSignal) {
      const applied = await applySnapshot(snapshot, signal);
      return applied.ok ? indexing.resumeIndex(applied.value.conversationId, signal) : applied;
    },
    getIndex, watchIndex,
    getMessage: (target: MessageRef, signal?: AbortSignal) => io.read(['messages'], signal, async (tx) => {
      requireInput(validId(target.conversationId) && validId(target.messageId), 'Invalid message ID.');
      const msg = await get<StoredMessage>(tx, 'messages', [target.conversationId, target.messageId]);
      return msg ? publicMessage(msg) : null;
    }),
    readMessages: (query: MessagePageRequest, signal?: AbortSignal) => io.read(['conversations', 'messages'], signal, async (tx) => {
      requireInput(Number.isInteger(query.limit) && query.limit >= 1 && query.limit <= 100, 'Invalid page size.');
      const row = await conversation(tx, query.conversationId);
      const identity = JSON.stringify(['messages', row.conversationId]);
      const start = pageOffset(query.cursor, identity, row);
      requireInput(start <= row.messageIds.length, 'Invalid message offset.');
      const ids = row.messageIds.slice(start, start + query.limit);
      const messages = await Promise.all(ids.map(async (id) => publicMessage(requireFound(
        await get<StoredMessage>(tx, 'messages', [row.conversationId, id])))));
      const end = start + ids.length;
      return { ...summary(row), messages, nextCursor: end < row.messageIds.length ? pageCursor(identity, row, end) : null };
    }),
    close: () => io.close(),
  };
  return service satisfies MessageRepository & SearchService;
}

/** Worker startup resumes durable pending work left by suspension or interruption. */
export async function openDataService(signal?: AbortSignal): Promise<Result<ReturnType<typeof createDataService>>> {
  if (signal?.aborted) return { ok: false, error: failure(aborted()) };
  const opened = await openDatabase();
  if (!opened.ok) return opened;
  const service = createDataService(opened.value);
  const recovered = await service.recoverIndexes(signal);
  if (!recovered.ok) { service.close(); return recovered; }
  return { ok: true, value: service };
}
