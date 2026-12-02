import type { ConversationMessage, ConversationMetadata, ErrorCode, HistoryTranscript, NavigationItem, Result } from '../../../shared';
import { messagePreview } from '../../../shared/indexing/text';

export const site = 'https://chatgpt.com';
export const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
export const textId = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
export const chatId = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9_-]+$/iu.test(value);

export class HistoryError extends Error {
  constructor(readonly code: ErrorCode, message: string) { super(message); }
}
export function asFailure(error: unknown): Result<never> {
  return { ok: false, error: error instanceof HistoryError ? { code: error.code, message: error.message } :
    { code: 'UNAVAILABLE', message: '无法读取 ChatGPT 历史，请重试或选择官方导出的对话 JSON。' } };
}
export function incomplete(): never {
  throw new HistoryError('ADAPTER_UNAVAILABLE', '无法确认完整的对话分支或消息正文。请刷新重试或选择官方导出的对话 JSON。');
}
export function metadata(body: Record<string, unknown>, expectedId?: string): ConversationMetadata {
  const id = body.conversation_id ?? body.id;
  if (!chatId(id)) return incomplete();
  if ((expectedId !== undefined && id !== expectedId) || (body.id != null && body.id !== id)) {
    throw new HistoryError('CONVERSATION_CHANGED', '返回的历史记录与所选会话不同。');
  }
  return { conversationId: id, title: typeof body.title === 'string' ? body.title : null, url: site + '/c/' + id };
}

const hiddenTypes = new Set(['thoughts', 'reasoning_recap', 'execution_output', 'model_editable_context',
  'user_editable_context', 'system_error', 'tool_request', 'tether_quote', 'tether_browsing_display']);
const mediaLabels = new Map<string, string>([
  ['image_asset_pointer', '图片'], ['audio_asset_pointer', '音频'], ['video_asset_pointer', '视频'],
  ['file_asset_pointer', '附件'], ['file', '附件'], ['real_time_user_audio_video_asset_pointer', '音视频'],
  ['super_widget', '互动卡片'],
]);

function bodyText(content: Record<string, unknown>, attachments: unknown) {
  const lines: string[] = [];
  const assets = new Set<string>();
  const files = new Map<string, string>();
  if (attachments != null && !Array.isArray(attachments)) return incomplete();
  for (const file of attachments ?? []) {
    if (!object(file)) return incomplete();
    const name = file.name ?? file.filename;
    if (textId(file.id) && textId(name)) files.set(file.id, name);
  }
  let omittedParts = 0;
  function asset(label: string, name?: unknown) {
    lines.push('[' + label + (textId(name) ? '：' + name : '') + ']');
    omittedParts++;
  }
  const type = content.content_type;
  if (type === 'text' || type === 'multimodal_text') {
    if (!Array.isArray(content.parts)) return incomplete();
    for (const part of content.parts) {
      if (typeof part === 'string') { if (part.length) lines.push(part); continue; }
      if (!object(part)) return incomplete();
      if (part.content_type === 'text' || part.content_type === 'audio_transcription' || part.content_type === 'text_part') {
        if (typeof part.text !== 'string') return incomplete();
        lines.push(part.text);
        continue;
      }
      const label = mediaLabels.get(String(part.content_type));
      if (!label) return incomplete();
      const fileId = textId(part.asset_pointer) ? part.asset_pointer.replace(/^(?:file-service|sediment):\/\//u, '') : null;
      if (fileId) assets.add(fileId);
      asset(label, part.name ?? (fileId ? files.get(fileId) : null));
    }
  } else if (type === 'code' || type === 'audio_transcription') {
    if (typeof content.text !== 'string') return incomplete();
    lines.push(content.text);
  } else {
    const label = mediaLabels.get(String(type));
    if (!label) return incomplete();
    asset(label, content.name);
  }
  if (Array.isArray(attachments)) {
    for (const item of attachments) {
      if (!object(item)) return incomplete();
      if (textId(item.id) && assets.has(item.id)) continue;
      if (textId(item.id)) assets.add(item.id);
      asset('附件', item.name ?? item.filename);
    }
  }
  return { text: lines.join('\n'), omittedParts };
}

function visibleMessage(message: unknown) {
  if (!object(message) || !object(message.author) || !textId(message.author.role)) return incomplete();
  const role = message.author.role;
  const details = object(message.metadata) ? message.metadata : {};
  if (details.is_visually_hidden_from_conversation === true || details.is_user_system_message === true ||
    details.is_visually_hidden_reasoning_group === true || details.is_contextual_answers_system_message === true) return null;
  if (role === 'tool' || role === 'system' || role === 'developer') return null;
  if (role !== 'user' && role !== 'assistant') return incomplete();
  const channel = message.channel ?? details.channel;
  if ((message.recipient != null && message.recipient !== 'all') || channel === 'analysis') return null;
  const content = message.content;
  if (!object(content)) return incomplete();
  if (hiddenTypes.has(String(content.content_type))) return null;
  // An unaddressed commentary preamble can be a user-visible progress message.
  // Commentary directed to a tool or marked as part of reasoning is not public.
  if (channel === 'commentary' && details.reasoning_status === 'is_reasoning') return null;
  if (channel != null && channel !== 'final' && channel !== 'commentary') return incomplete();
  if (!textId(message.id)) return incomplete();
  return { id: message.id, role: role as ConversationMessage['role'], content, details, status: message.status };
}

/** Directory entries retain only public previews, including during an unfinished assistant turn. */
export function directoryItems(conversationId: string, records: readonly unknown[], publicMessageIds?: string[]): NavigationItem[] {
  const items: NavigationItem[] = [];
  const seen = new Set<string>();
  for (const record of records) {
    const message = visibleMessage(record);
    if (!message) continue;
    if (seen.has(message.id)) return incomplete();
    seen.add(message.id);
    publicMessageIds?.push(message.id);
    let preview: string;
    try { preview = messagePreview(bodyText(message.content, message.details.attachments).text); }
    catch (error) {
      if (!(error instanceof HistoryError) || error.code !== 'ADAPTER_UNAVAILABLE') throw error;
      // A new attachment/card format may have no readable preview. Keep the real question's identity.
      if (message.role !== 'user') continue;
      preview = '';
    }
    if (!preview && message.role === 'assistant') continue;
    items.push({ conversationId, messageId: message.id, role: message.role, preview, bookmark: null });
  }
  return items;
}

/** Projects only messages the user can see. Public text and code retain their original whitespace. */
export function projectBranch(meta: ConversationMetadata, records: readonly unknown[], source: HistoryTranscript['source']): HistoryTranscript {
  const messages: ConversationMessage[] = [];
  const ids = new Set<string>();
  let omittedParts = 0;
  let emptyAssistant = false;
  for (const record of records) {
    const message = visibleMessage(record);
    if (!message) continue;
    const { role, content, details } = message;
    if (ids.has(message.id)) return incomplete();
    ids.add(message.id);
    const body = bodyText(content, details.attachments);
    // A blank assistant text node sometimes precedes tool calls and the final answer.
    // An unmatched blank at the end of that turn has no confirmable response body.
    if (role === 'user' && emptyAssistant) return incomplete();
    if (!body.text.trim()) {
      if (role !== 'assistant') return incomplete();
      emptyAssistant = true;
      continue;
    }
    if (role === 'assistant') emptyAssistant = false;
    const state = message.status === 'in_progress' ? 'streaming' :
      message.status === 'finished_successfully' || role === 'user' ? 'final' : 'unknown';
    messages.push({ conversationId: meta.conversationId, messageId: message.id, role, state, text: body.text });
    omittedParts += body.omittedParts;
  }
  if (emptyAssistant || !messages.length) return incomplete();
  return { metadata: meta, messages, source, omittedParts };
}

export function branchRecords(raw: unknown, expectedId?: string) {
  if (!object(raw) || !object(raw.mapping) || !textId(raw.current_node)) return incomplete();
  const meta = metadata(raw, expectedId);
  const roots = Object.values(raw.mapping).filter(node => object(node) &&
    (node.parent === null || (node.message === null && node.parent === undefined)));
  if (roots.length !== 1) return incomplete();
  const records: unknown[] = [];
  const visited = new Set<string>();
  let child: string | undefined;
  let key: unknown = raw.current_node;
  while (key !== null) {
    if (!textId(key) || /^paginated-root(?:$|[:_-])/iu.test(key) || visited.has(key) || !Object.hasOwn(raw.mapping, key)) return incomplete();
    visited.add(key);
    const node: unknown = raw.mapping[key];
    if (!object(node) || !Object.hasOwn(node, 'message') || (node.id !== undefined && node.id !== key)) return incomplete();
    if (node.children !== undefined && (!Array.isArray(node.children) || (child && !node.children.includes(child)))) return incomplete();
    if (node.message === null && node.parent != null) return incomplete();
    if (node.message !== null) records.push(node.message);
    // Early exports can omit parent only on their message-less root sentinel.
    child = key;
    key = node.message === null && node.parent === undefined ? null : node.parent;
  }
  return { meta, records: records.reverse() };
}

export function parseHistoryTranscript(raw: unknown, source: HistoryTranscript['source'], expectedId?: string): Result<HistoryTranscript> {
  try {
    const { meta, records } = branchRecords(raw, expectedId);
    return { ok: true, value: projectBranch(meta, records, source) };
  } catch (error) { return asFailure(error); }
}
