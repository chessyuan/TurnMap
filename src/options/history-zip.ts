import { BlobReader, BlobWriter, ZipReader } from '@zip.js/zip.js/lib/zip-core-native.js';

export class ArchiveInputError extends Error {}

/** Open only the conversation shards and conversation subarchives in a ChatGPT export. */
async function* zipShards(blob: Blob, signal: AbortSignal, depth: number): AsyncGenerator<Blob> {
  const zip = new ZipReader(new BlobReader(blob), { useWebWorkers: false, useCompressionStream: true, signal });
  let found = false;
  try {
    for await (const entry of zip.getEntriesGenerator()) {
      signal.throwIfAborted();
      if (entry.directory) continue;
      const path = entry.filename.replace(/\\/gu, '/');
      if (path.split('/').includes('__MACOSX')) continue;
      const name = path.split('/').pop() ?? '';
      const json = /^conversations(?:[-_]\d+)?\.json$/iu.test(name);
      const nested = /^conversations?(?:[_. -].*)?\.zip$/iu.test(name);
      if (!json && !nested) continue;
      if (entry.encrypted) throw new ArchiveInputError('会话分卷已加密，请先解压，再选择 conversations JSON 文件。');
      if (nested && depth >= 2) throw new ArchiveInputError('会话分卷还有一层压缩，请先解开外层 ZIP 再选择其中的会话文件。');
      const content = await entry.getData(new BlobWriter(json ? 'application/json' : 'application/zip'),
        { signal, checkSignature: true });
      if (json) yield content;
      else yield* zipShards(content, signal, depth + 1);
      found = true;
    }
  } catch (error) {
    if (signal.aborted || error instanceof ArchiveInputError) throw error;
    throw new ArchiveInputError('无法读取此 ZIP 的会话分卷，请解压后选择 conversations.json 或 conversations-000.json 等分卷。');
  } finally { await zip.close(); }
  if (!found) throw new ArchiveInputError('此 ZIP 中没有找到 conversations.json 或编号会话分卷。请选择 ChatGPT 官方数据导出包。');
}

export async function* conversationShards(file: File, signal: AbortSignal): AsyncGenerator<Blob> {
  const header = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  signal.throwIfAborted();
  if (/\.zip$/iu.test(file.name) || (header[0] === 0x50 && header[1] === 0x4b)) {
    yield* zipShards(file, signal, 0);
  } else yield file;
}
