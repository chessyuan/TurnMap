import type { ConversationMetadata, ErrorCode, Result, TurnMapError } from '../../../shared';

export function problem(code: ErrorCode): TurnMapError {
  const messages: Partial<Record<ErrorCode, string>> = {
    INVALID_INPUT: 'A nonempty identifier is required.',
    UNSUPPORTED_PAGE: 'This document is outside ChatGPT.',
    CONVERSATION_CHANGED: 'The active conversation changed.',
    ADAPTER_UNAVAILABLE: 'The conversation DOM is unavailable.',
    NOT_RENDERED: 'The target message is not visible in the conversation.',
    ORDER_CONFLICT: 'Adjacent message order could not be verified.',
    BUSY: 'An earlier-window request is already running.',
    ABORTED: 'The operation was cancelled.',
  };
  return { code, message: messages[code] ?? code };
}

export function currentPage(doc: Document, signal?: AbortSignal): Result<ConversationMetadata | null> {
  if (signal?.aborted) return { ok: false, error: problem('ABORTED') };
  const location = doc.defaultView?.location;
  if (location?.origin !== 'https://chatgpt.com') return { ok: false, error: problem('UNSUPPORTED_PAGE') };
  const match = /^\/(?:g\/[^/]+\/)?c\/([A-Za-z0-9_-]+)\/?$/.exec(location.pathname);
  if (!match?.[1]) return { ok: true, value: null };
  const title = doc.title.trim();
  return { ok: true, value: {
    conversationId: match[1], url: location.origin + location.pathname.replace(/\/$/, ''),
    title: title && title !== 'ChatGPT' ? title : null,
  } };
}

export function boundPage(doc: Document, id: string, signal?: AbortSignal): Result<ConversationMetadata> {
  const page = currentPage(doc, signal);
  if (!page.ok) return page;
  if (typeof id !== 'string' || !id.trim()) return { ok: false, error: problem('INVALID_INPUT') };
  if (page.value?.conversationId !== id) return { ok: false, error: problem('CONVERSATION_CHANGED') };
  return { ok: true, value: page.value };
}

export function conversationRoot(doc: Document): Element | null {
  const timeline = doc.querySelector('[data-app-action-timeline-scroll][role="region"]');
  return timeline?.querySelector('[data-thread-find-target="conversation"]') ?? timeline ??
    doc.querySelector('[data-thread-find-target="conversation"]') ?? doc.querySelector('main,[role="main"]');
}
