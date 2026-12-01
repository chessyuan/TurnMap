import type { ConversationMessage } from '..';
import { foldText, gramKeys, type Span } from './text';

export type SearchField = 'body' | 'heading' | 'code';

export function markdownFields(text: string) {
  const heading: Span[] = [];
  const code: Span[] = [];
  let fence: { marker: string; width: number; start: number } | undefined;
  let previous: Span | undefined;
  for (const match of text.matchAll(/[^\r\n]+|\r\n|[\r\n]/g)) {
    const line = match[0], start = match.index!, end = start + line.length;
    if (/^[\r\n]/.test(line)) {
      if (previous && start > previous.end) previous = undefined;
      continue;
    }
    if (fence) {
      const closing = /^ {0,3}(\x60{3,}|~{3,})[ \t]*$/.exec(line);
      if (closing && closing[1]![0] === fence.marker && closing[1]!.length >= fence.width) {
        if (start > fence.start) code.push({ start: fence.start, end: start });
        fence = undefined;
      }
      continue;
    }
    const opening = /^ {0,3}(\x60{3,}|~{3,})/.exec(line);
    if (opening) {
      fence = { marker: opening[1]![0]!, width: opening[1]!.length, start: end };
      previous = undefined;
      continue;
    }
    if (/^ {0,3}#{1,6}(?:[ \t]+|$)/.test(line)) heading.push({ start, end });
    else if (previous && /^ {0,3}(?:=+|-+)\s*$/.test(line)) heading.push(previous);
    if (/^(?: {4}|\t)\S?/.test(line)) code.push({ start, end });
    else for (const inline of line.matchAll(/(\x60+)([^\x60]+?)\1(?!\x60)/g)) {
      const at = start + inline.index! + inline[1]!.length;
      code.push({ start: at, end: at + inline[2]!.length });
    }
    previous = line.trim() ? { start, end } : undefined;
  }
  if (fence && fence.start < text.length) code.push({ start: fence.start, end: text.length });
  return { heading, code };
}

export function buildDocument(message: ConversationMessage, fields = markdownFields(message.text)) {
  const keys = new Set<string>();
  // Literal and folded search share candidates; verification always uses the requested semantics.
  gramKeys(message.text, 'b', keys);
  gramKeys(foldText(message.text).text, 'b', keys);
  for (const field of ['heading', 'code'] as const) {
    for (const { start, end } of fields[field]) {
      gramKeys(foldText(message.text.slice(start, end)).text, field[0]!, keys);
    }
  }
  return { conversationId: message.conversationId, messageId: message.messageId, role: message.role,
    fields, keys: Array.from(keys, (key) => [message.conversationId, key]) };
}

export type SearchDocument = ReturnType<typeof buildDocument>;
