import type { ConversationMessage, ConversationMetadata, ErrorCode, HistoryTranscript, Result } from '../../../shared';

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
      if (textId(part.asset_pointer)) assets.add(part.asset_pointer.replace(/^(?:file-service|sediment):\/\//u, ''));
      asset(label, part.name);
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

/** Projects only messages the user can see. Public text and code retain their original whitespace. */
export function projectBranch(meta: ConversationMetadata, records: readonly unknown[], source: HistoryTranscript['source']): HistoryTranscript {
  const messages: ConversationMessage[] = [];
  const ids = new Set<string>();
  let omittedParts = 0;
  let emptyAssistant = false;
  for (const message of records) {
    if (!object(message) || !object(message.author) || !textId(message.author.role)) return incomplete();
    const role = message.author.role;
    const details = object(message.metadata) ? message.metadata : {};
    if (role !== 'user' && role !== 'assistant' || details.is_visually_hidden_from_conversation === true) continue;
    const channel = message.channel ?? details.channel;
    if ((message.recipient != null && message.recipient !== 'all') || (channel != null && channel !== 'final')) continue;
    const content = message.content;
    if (!object(content)) return incomplete();
    if (hiddenTypes.has(String(content.content_type))) continue;
    if (!textId(message.id) || ids.has(message.id)) return incomplete();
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

export function parseHistoryTranscript(raw: unknown, source: HistoryTranscript['source'], expectedId?: string): Result<HistoryTranscript> {
  try {
    if (!object(raw) || !object(raw.mapping) || !textId(raw.current_node)) return incomplete();
    const meta = metadata(raw, expectedId);
    const records: unknown[] = [];
    const visited = new Set<string>();
    let key: unknown = raw.current_node;
    while (key !== null) {
      if (!textId(key) || /^paginated-root(?:$|[:_-])/iu.test(key) || visited.has(key) || !Object.hasOwn(raw.mapping, key)) return incomplete();
      visited.add(key);
      const node: unknown = raw.mapping[key];
      if (!object(node) || !Object.hasOwn(node, 'message') || (node.id !== undefined && node.id !== key)) return incomplete();
      if (node.message !== null) records.push(node.message);
      // Early exports can omit parent only on their message-less root sentinel.
      key = node.message === null && node.parent === undefined ? null : node.parent;
    }
    return { ok: true, value: projectBranch(meta, records.reverse(), source) };
  } catch (error) { return asFailure(error); }
}
