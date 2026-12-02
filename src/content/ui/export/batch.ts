import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js/lib/zip-core-native.js';
import type { FeatureDataService, HistoryTranscript, Result } from '../../../shared';
import { collectHistoryExport } from './document';
import { serializeExport, type ExportFormat } from './formats';

export interface BatchTarget { conversationId: string; title: string | null; source: HistoryTranscript['source'] }
export interface BatchFailure { conversationId: string; title: string | null; reason: string }
export interface BatchProgress { total: number; completed: number; succeeded: number; failed: number; currentTitle: string }
export interface BatchOutcome { blob: Blob | null; succeeded: number; failures: readonly BatchFailure[] }

const cancelled = (): Result<never> => ({ ok: false, error: { code: 'ABORTED', message: '已取消批量导出。' } });

export async function buildHistoryZip(
  data: Pick<FeatureDataService, 'history' | 'getIndex'>, targets: readonly BatchTarget[], format: ExportFormat, signal: AbortSignal,
  onProgress?: (progress: BatchProgress) => void,
): Promise<Result<BatchOutcome>> {
  if (signal.aborted) return cancelled();
  const history = data.history;
  if (!history || !targets.length) return { ok: false, error: { code: 'INVALID_INPUT', message: '请选择有完整历史来源的对话。' } };
  const unique = [...new Map(targets.map(target => [target.conversationId, target])).values()];
  const failures: BatchFailure[] = [];
  const files: { conversationId: string; title: string | null; source: string; path: string; userCount: number; assistantCount: number }[] = [];
  let writer: ZipWriter<Blob> | undefined;
  let badConnections = 0;
  let pausedAccount = '';
  let currentTitle = '';
  const progress = () => onProgress?.({ total: unique.length, completed: files.length + failures.length,
    succeeded: files.length, failed: failures.length, currentTitle });

  async function read(target: BatchTarget) {
    if (target.source === 'account' && pausedAccount) return { ok: false as const, error: { message: pausedAccount } };
    try {
      const result = await history!.read(target.conversationId, signal, target.source);
      if (target.source === 'account') {
        badConnections = !result.ok && result.error.code === 'UNAVAILABLE' ? badConnections + 1 : 0;
        if (!result.ok && (result.error.code === 'BUSY' || badConnections >= 3)) {
          pausedAccount = '本段未读取。账号历史暂时不可用，请稍后重试。' + result.error.message;
        }
      }
      if (!result.ok) return result;
      if (result.value.metadata.conversationId !== target.conversationId || result.value.source !== target.source) {
        return { ok: false as const, error: { message: '返回的对话或来源与选择不一致。' } };
      }
      return await collectHistoryExport(data, result.value, signal);
    } catch {
      return { ok: false as const, error: { message: '无法读取这段对话的完整内容。' } };
    }
  }

  try {
    for (const [position, target] of unique.entries()) {
      if (signal.aborted) return cancelled();
      currentTitle = target.title || target.conversationId;
      progress();
      const result = await read(target);
      if (signal.aborted) return cancelled();
      if (!result.ok) {
        failures.push({ conversationId: target.conversationId, title: target.title, reason: result.error.message });
      } else {
        const doc = result.value;
        const file = serializeExport(doc, format);
        const sequence = String(position + 1).padStart(String(unique.length).length, '0');
        const path = sequence + '-' + file.filename;
        // Native CompressionStream runs inside the options page, without a worker or a network dependency.
        writer ??= new ZipWriter(new BlobWriter('application/zip'), { useWebWorkers: false, useCompressionStream: true });
        await writer.add(path, new TextReader(file.source), { signal });
        files.push({ conversationId: target.conversationId, title: doc.conversation.title, path, source: target.source,
          userCount: doc.history!.userCount, assistantCount: doc.history!.assistantCount });
      }
      progress();
    }
    if (!writer) return { ok: true, value: { blob: null, succeeded: 0, failures } };
    const report = { exportedAt: new Date().toISOString(), requested: unique.length, succeeded: files.length,
      failed: failures.length, format, files, failures };
    await writer.add('manifest.json', new TextReader(JSON.stringify(report, null, 2) + '\n'), { signal });
    const blob = await writer.close();
    writer = undefined;
    return signal.aborted ? cancelled() : { ok: true, value: { blob, succeeded: files.length, failures } };
  } catch {
    return signal.aborted ? cancelled() : { ok: false, error: { code: 'UNAVAILABLE', message: '生成 ZIP 失败，请缩小本次选择后重试。' } };
  } finally {
    if (writer) await writer.close().catch(() => {});
  }
}
