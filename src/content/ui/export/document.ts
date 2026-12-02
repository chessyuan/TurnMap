import type {
  Bookmark, ConversationMessage, ConversationMetadata, FeatureDataService, IndexCoverage,
  HistoryTranscript, MessageHeading, MessageRef, MessageRole, Result, SearchHit, TopicGroup,
} from '../../../shared';
import { extractMarkdownHeadings } from '../../extraction/headings';

export type ExportScope = { kind: 'conversation' | 'bookmarks' } |
  { kind: 'topics'; topicId?: string } | { kind: 'search'; text: string; role?: MessageRole };

export interface ExportEntry {
  target: MessageRef;
  ordinal: number | null;
  role: MessageRole | null;
  state: ConversationMessage['state'] | null;
  text: string | null;
  heading?: MessageHeading;
  headings?: readonly MessageHeading[];
  bookmark?: Bookmark;
  hit?: SearchHit;
}

export interface ExportDocument {
  schemaVersion: 1 | 2;
  exportedAt: string;
  conversation: ConversationMetadata;
  scope: ExportScope;
  coverage: IndexCoverage | null;
  history?: { source: HistoryTranscript['source']; userCount: number; assistantCount: number; omittedParts: number; annotationRevision: number | null };
  entries: ExportEntry[];
  bookmarks: readonly Bookmark[];
  topics: readonly TopicGroup[];
  unresolvedCount: number;
  completeness: string;
}

const stale = (): Result<never> => ({ ok: false, error: { code: 'STALE_CURSOR', message: '索引在导出期间发生变化，请重新导出。' } });
const stopped = (): Result<never> => ({ ok: false, error: { code: 'ABORTED', message: '导出已取消。' } });
const missing = (): Result<never> => ({ ok: false, error: { code: 'NOT_FOUND', message: '未找到所选会话或主题。' } });

/** Follow the adapter's text projection. If a DOM heading cannot be uniquely
 * aligned with its Markdown block, keep its bookmark and flag the missing text. */
function headingSection(message: ConversationMessage, id: string) {
  const headings = message.headings ?? [];
  const at = headings.findIndex(h => h.id === id);
  const heading = headings[at];
  if (!heading) return { text: null };
  const parsed = extractMarkdownHeadings(message.text);
  function offset(h: MessageHeading) {
    const normalized = (text: string) => text.trim().replace(/\s+/gu, ' ');
    const same = headings.filter(other => other.level === h.level && normalized(other.text) === normalized(h.text));
    const blocks = parsed.filter(other => other.level === h.level && normalized(other.title) === normalized(h.text));
    return same.length === blocks.length ? blocks[same.findIndex(other => other.id === h.id)]?.offset : undefined;
  }
  const start = offset(heading);
  const next = headings.slice(at + 1).find(h => h.level <= heading.level);
  const end = next ? offset(next) : message.text.length;
  return { heading, text: start === undefined || end === undefined || end <= start ? null : message.text.slice(start, end).trimEnd() };
}

interface Selection { target: MessageRef; bookmark?: Bookmark; hit?: SearchHit }

export async function collectHistoryExport(
  data: Pick<FeatureDataService, 'getIndex'>, transcript: HistoryTranscript, signal: AbortSignal,
): Promise<Result<ExportDocument>> {
  if (signal.aborted) return stopped();
  const { metadata, messages, source, omittedParts } = transcript;
  const ids = new Set<string>();
  const entries: ExportEntry[] = [];
  let userCount = 0;
  let assistantCount = 0;
  for (const message of messages) {
    if (message.conversationId !== metadata.conversationId || ids.has(message.messageId) || !message.text.trim()) {
      return { ok: false, error: { code: 'INVALID_INPUT', message: '会话消息的身份或正文不完整，请重新读取。' } };
    }
    if (message.state === 'streaming') {
      return { ok: false, error: { code: 'BUSY', message: '回答仍在生成，请等回答完成后再导出完整对话。' } };
    }
    ids.add(message.messageId);
    if (message.role === 'user') userCount++;
    else assistantCount++;
    entries.push({ target: { conversationId: metadata.conversationId, messageId: message.messageId },
      ordinal: entries.length + 1, role: message.role, state: message.state, text: message.text,
      ...(message.headings && { headings: message.headings }) });
  }
  if (!assistantCount) return { ok: false, error: { code: 'NOT_FOUND',
    message: '所选来源没有已完成的公开 AI 回答。请核对对话或选取其他来源后重新导出。' } };

  const projection = await data.getIndex(metadata.conversationId, signal);
  if (!projection.ok) return projection;
  if (signal.aborted) return stopped();
  const index = projection.value;
  const bookmarks = index?.bookmarks ?? index?.items.flatMap(item => item.bookmark ? [item.bookmark] : []) ?? [];
  const history = { source, userCount, assistantCount, omittedParts, annotationRevision: index?.revision ?? null };
  const sourceLabel = source === 'account' ? '当前 ChatGPT 账号' : '所选 ChatGPT 导出文件';
  const completeness = sourceLabel + '的当前分支从开头到最后一个节点共 ' + entries.length + ' 条公开消息，' +
    '包括 ' + userCount + ' 条用户消息和 ' + assistantCount + ' 条 AI 回答。' +
    (omittedParts ? '另有 ' + omittedParts + ' 个非文本内容仅保留文字说明。' : '');
  return { ok: true, value: { schemaVersion: 2, exportedAt: new Date().toISOString(), conversation: metadata,
    scope: { kind: 'conversation' }, coverage: null, history, entries, bookmarks, topics: index?.topics ?? [],
    unresolvedCount: 0, completeness } };
}

export async function collectExport(
  data: Pick<FeatureDataService, 'getCoverage' | 'getIndex' | 'readMessages' | 'search'>,
  conversationId: string, scope: ExportScope, signal: AbortSignal,
): Promise<Result<ExportDocument>> {
  if (signal.aborted) return stopped();
  if (scope.kind === 'search' && !scope.text.trim()) {
    return { ok: false, error: { code: 'INVALID_INPUT', message: '请输入搜索关键词。' } };
  }
  const before = await data.getCoverage(conversationId, signal);
  if (!before.ok) return before;
  const read = await data.getIndex(conversationId, signal);
  if (!read.ok) return read;
  const index = read.value;
  if (!index) return missing();
  if (index.revision !== before.value.revision) return stale();
  const revision = index.revision;
  const ordinals = new Map(index.items.map((item, i) => [item.messageId, i + 1]));
  const ref = (messageId: string): MessageRef => ({ conversationId, messageId });
  const marks = index.bookmarks ?? index.items.flatMap(item => item.bookmark ? [item.bookmark] : []);
  let topics: readonly TopicGroup[] = scope.kind === 'conversation' ? index.topics ?? [] : [];
  let selected: Selection[];
  if (scope.kind === 'search') {
    selected = [];
    let cursor: string | undefined;
    do {
      if (signal.aborted) return stopped();
      const result = await data.search({ conversationId, text: scope.text, limit: 100,
        ...(scope.role && { role: scope.role }), ...(cursor && { cursor }) }, signal);
      if (!result.ok) return result;
      if (result.value.revision !== revision) return stale();
      for (const hit of result.value.hits) selected.push({ target: ref(hit.messageId), hit });
      cursor = result.value.nextCursor ?? undefined;
    } while (cursor);
  } else if (scope.kind === 'bookmarks') {
    selected = marks.map(bookmark => ({ target: { ...ref(bookmark.messageId),
      ...(bookmark.headingId !== undefined && { headingId: bookmark.headingId }) }, bookmark }));
  } else if (scope.kind === 'topics') {
    topics = (index.topics ?? []).filter(group => scope.topicId === undefined || group.id === scope.topicId);
    if (scope.topicId !== undefined && !topics.length) return missing();
    const members = new Set(topics.flatMap(group => group.messageIds));
    const ordered = index.items.filter(item => members.delete(item.messageId)).map(item => item.messageId);
    selected = [...ordered, ...members].map(id => ({ target: ref(id) }));
  } else {
    selected = index.items.map(item => ({ target: ref(item.messageId) }));
  }

  const needed = new Set(selected.map(entry => entry.target.messageId));
  const messages = new Map<string, ConversationMessage>();
  let cursor: string | undefined;
  while (needed.size) {
    if (signal.aborted) return stopped();
    const page = await data.readMessages({ conversationId, limit: 100, ...(cursor && { cursor }) }, signal);
    if (!page.ok) return page;
    if (page.value.revision !== revision) return stale();
    for (const message of page.value.messages) {
      if (needed.delete(message.messageId)) messages.set(message.messageId, message);
    }
    if (!page.value.nextCursor) break;
    cursor = page.value.nextCursor;
  }
  const after = await data.getCoverage(conversationId, signal);
  if (!after.ok) return after;
  if (signal.aborted) return stopped();
  if (after.value.revision !== revision || after.value.generation !== before.value.generation) return stale();
  const entries: ExportEntry[] = selected.map(entry => {
    const message = messages.get(entry.target.messageId);
    const body = message && entry.target.headingId !== undefined
      ? headingSection(message, entry.target.headingId) : { text: message?.text ?? null };
    return { ...entry, ...(entry.target.headingId === undefined && message?.headings && { headings: message.headings }),
      ordinal: ordinals.get(entry.target.messageId) ?? null, role: message?.role ?? null,
      state: message?.state ?? null, ...body };
  });
  const unresolvedCount = entries.filter(entry => entry.text === null).length;
  let annotationCoverage = '';
  if (scope.kind === 'conversation') {
    const missingMarks = marks.filter(mark => {
      const message = messages.get(mark.messageId);
      return !message || (mark.headingId !== undefined && !message.headings?.some(h => h.id === mark.headingId));
    });
    const missingMembers = new Set(topics.flatMap(topic => topic.messageIds).filter(id => !messages.has(id)));
    annotationCoverage = '附带 ' + marks.length + ' 个收藏和 ' + topics.length + ' 个主题，其中 ' +
      missingMarks.length + ' 个收藏目标、' + missingMembers.size + ' 条主题成员消息无法在本次正文中定位。';
  }
  const { generation, loadedCount, indexedCount, pendingCount, failedCount, historyStartReached, messageCount } = after.value;
  const coverage = { conversationId, revision, generation, messageCount, loadedCount, indexedCount, pendingCount,
    failedCount, historyStartReached };
  const completeness = [
    historyStartReached ? '已观测到对话开头。' : '尚未确认对话开头，更早的消息可能尚未加载。',
    '本地已收录 ' + loadedCount + ' 条消息，全文索引已完成 ' + indexedCount + ' 条，待处理 ' + pendingCount + ' 条，失败 ' + failedCount + ' 条。',
    '本次导出 ' + entries.length + ' 个条目，其中 ' + unresolvedCount + ' 个目标缺少可确认的正文。',
    scope.kind === 'conversation' ? '本地正文含 ' + entries.filter(entry => entry.role === 'user').length +
      ' 条用户消息和 ' + entries.filter(entry => entry.role === 'assistant').length + ' 条 AI 消息。' : '',
    annotationCoverage,
    '数据来源为本次修订中已观测的页面内容，未加载的消息或其他对话分支可能尚未收录。',
  ].filter(Boolean).join(' ');
  const bookmarks = scope.kind === 'conversation' || scope.kind === 'bookmarks' ? marks : [];
  return { ok: true, value: { schemaVersion: 1, exportedAt: new Date().toISOString(), conversation: index.metadata,
    scope, coverage, entries, bookmarks, topics, unresolvedCount, completeness } };
}
