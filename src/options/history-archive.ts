import type { ConversationMetadata, HistoryTranscript, Result } from '../shared';
import { parseHistoryTranscript } from '../content/adapters/chatgpt/account-history';
import { failure } from '../entrypoints/protocol';
import { ArchiveInputError, conversationShards } from './history-zip';

interface ArchiveEntry {
  metadata: ConversationMetadata;
  record: Blob;
  updatedAt: number;
}

const cancelled = () => failure('ABORTED', '已取消读取文件。');
const invalid = () => failure('INVALID_INPUT', '请选择 ChatGPT 官方导出 ZIP 或其中的 conversations JSON 文件。可同时选择多个分卷。');

/** Find object boundaries in UTF-8. Keep File slices, so memory use while browsing
 * an archive is proportional to its catalog and the largest individual chat. */
async function* chatRecords(file: Blob, signal: AbortSignal): AsyncGenerator<Blob> {
  const prefix = new Uint8Array(await file.slice(0, 3).arrayBuffer());
  let offset = prefix[0] === 0xef && prefix[1] === 0xbb && prefix[2] === 0xbf ? 3 : 0;
  const reader = file.slice(offset).stream().getReader();
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  let phase: 'root' | 'first' | 'entry' | 'separator' | 'done' = 'root';
  let array = false;
  let depth = 0;
  let start = 0;
  let string = false;
  let escaped = false;
  try {
    while (!signal.aborted) {
      const chunk = await reader.read();
      if (chunk.done) break;
      for (const byte of chunk.value) {
        const position = offset++;
        if (depth) {
          if (string) {
            if (escaped) escaped = false;
            else if (byte === 92) escaped = true;
            else if (byte === 34) string = false;
          } else if (byte === 34) string = true;
          else if (byte === 123 || byte === 91) depth++;
          else if (byte === 125 || byte === 93) {
            if (--depth === 0) {
              phase = array ? 'separator' : 'done';
              yield file.slice(start, offset);
              if (signal.aborted) return;
            }
          }
          continue;
        }
        if (byte === 32 || byte === 9 || byte === 10 || byte === 13) continue;
        if (phase === 'root' && byte === 91) { array = true; phase = 'first'; }
        else if ((phase === 'root' || phase === 'first' || phase === 'entry') && byte === 123) { start = position; depth = 1; }
        else if ((phase === 'first' || phase === 'separator') && byte === 93) phase = 'done';
        else if (phase === 'separator' && byte === 44) phase = 'entry';
        else throw Error('Invalid conversation array');
      }
    }
    if (!signal.aborted && (phase !== 'done' || depth)) throw Error('Incomplete conversation array');
  } finally {
    signal.removeEventListener('abort', abort);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function indexEntry(raw: unknown, record: Blob): ArchiveEntry | null {
  if (!raw || typeof raw !== 'object' || !('mapping' in raw) || !raw.mapping || typeof raw.mapping !== 'object') return null;
  const id = 'conversation_id' in raw && raw.conversation_id || ('id' in raw && raw.id);
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]+$/u.test(id)) return null;
  return { record, metadata: { conversationId: id, title: 'title' in raw && typeof raw.title === 'string' ? raw.title : null,
    url: 'https://chatgpt.com/c/' + id }, updatedAt: 'update_time' in raw && typeof raw.update_time === 'number' ? raw.update_time : 0 };
}

export function createFileHistory() {
  const entries = new Map<string, ArchiveEntry>();
  let loading = false;
  return {
    has: (id: string) => entries.has(id),
    list: () => [...entries.values()].map(entry => entry.metadata),
    async load(files: readonly File[], signal: AbortSignal): Promise<Result<number>> {
      if (signal.aborted) return cancelled();
      if (!files.length) return invalid();
      if (loading) return failure('BUSY', '正在读取另一组会话文件。');
      loading = true;
      const batch = new Map<string, ArchiveEntry>();
      try {
        for (const file of files) {
          for await (const shard of conversationShards(file, signal)) {
            for await (const record of chatRecords(shard, signal)) {
              const entry = indexEntry(JSON.parse(await record.text()), record);
              if (!entry) return invalid();
              const id = entry.metadata.conversationId;
              if ((batch.get(id)?.updatedAt ?? -Infinity) <= entry.updatedAt) batch.set(id, entry);
            }
          }
          if (signal.aborted) return cancelled();
        }
        for (const [id, entry] of batch) {
          if ((entries.get(id)?.updatedAt ?? -Infinity) <= entry.updatedAt) entries.set(id, entry);
        }
        return { ok: true, value: batch.size };
      } catch (error) {
        if (signal.aborted) return cancelled();
        return error instanceof ArchiveInputError ? failure('INVALID_INPUT', error.message) : invalid();
      }
      finally { loading = false; }
    },
    async read(id: string, signal: AbortSignal): Promise<Result<HistoryTranscript>> {
      if (signal.aborted) return cancelled();
      const entry = entries.get(id);
      if (!entry) return failure('NOT_FOUND', '所选文件中没有这段对话。');
      try {
        const raw: unknown = JSON.parse(await entry.record.text());
        return signal.aborted ? cancelled() : parseHistoryTranscript(raw, 'archive', id);
      } catch { return signal.aborted ? cancelled() : invalid(); }
    },
  };
}
