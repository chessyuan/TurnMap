import type { ConversationMetadata, ErrorCode, Result, TurnMapError } from '../../../shared';
import { Visibility } from '../../extraction/visible';

export function problem(code: ErrorCode): TurnMapError {
  const messages: Partial<Record<ErrorCode, string>> = {
    INVALID_INPUT: 'A nonempty identifier is required.',
    UNSUPPORTED_PAGE: 'This document is outside ChatGPT.',
    CONVERSATION_CHANGED: 'The active conversation changed.',
    ADAPTER_UNAVAILABLE: 'The conversation DOM is unavailable.',
    NOT_RENDERED: 'The target message is not visible in the conversation.',
    ORDER_CONFLICT: 'Adjacent message order could not be verified.',
    BUSY: 'An earlier-window request is already running.',
    UNAVAILABLE: 'The navigation index is unavailable.',
    ABORTED: 'The operation was cancelled.',
  };
  return { code, message: messages[code] ?? code };
}

export function currentPage(doc: Document, signal?: AbortSignal): Result<ConversationMetadata | null> {
  if (signal?.aborted) return { ok: false, error: problem('ABORTED') };
  const location = doc.defaultView?.location;
  if (location?.origin !== 'https://chatgpt.com') return { ok: false, error: problem('UNSUPPORTED_PAGE') };
  return { ok: true, value: conversationLink(new URL(location.href), doc.title) };
}

function conversationLink(url: URL, label: string): ConversationMetadata | null {
  if (url.origin !== 'https://chatgpt.com' || url.username || url.password) return null;
  const match = /^\/(?:g\/[^/]+\/)?c\/([A-Za-z0-9_-]+)\/?$/.exec(url.pathname);
  if (!match?.[1]) return null;
  const title = label.trim();
  return { conversationId: match[1], url: url.origin + url.pathname.replace(/\/$/, ''),
    title: title && title !== 'ChatGPT' ? title : null };
}

/** Navigation evidence is only a partial view when the account directory is unavailable. */
export function visibleConversations(doc: Document): ConversationMetadata[] {
  const current = currentPage(doc);
  if (!current.ok) return [];
  const chats = new Map<string, ConversationMetadata>();
  if (current.value) chats.set(current.value.conversationId, current.value);
  const navigation = 'nav,[role="navigation"],aside,#stage-slideover-sidebar,[data-testid="sidebar"]';
  const excluded = 'main,[role="main"],article,[data-thread-find-target="conversation"],[data-turn],[data-message-author-role],' +
    '[data-response-body],[contenteditable="true"],[hidden],[inert],[aria-hidden="true"]';
  for (const link of doc.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    if (!link.closest(navigation) || link.closest(excluded)) continue;
    const raw = link.getAttribute('href')?.trim();
    if (!raw || raw.startsWith('#') || raw.startsWith('?')) continue;
    let url: URL;
    try { url = new URL(raw, doc.baseURI); } catch { continue; }
    const title = link.textContent?.trim() || link.getAttribute('aria-label') || link.title || '';
    const chat = conversationLink(url, title.replace(/\s+/gu, ' '));
    if (chat && (!chats.has(chat.conversationId) || !chats.get(chat.conversationId)?.title)) chats.set(chat.conversationId, chat);
  }
  return [...chats.values()];
}

export function boundPage(doc: Document, id: string, signal?: AbortSignal): Result<ConversationMetadata> {
  const page = currentPage(doc, signal);
  if (!page.ok) return page;
  if (typeof id !== 'string' || !id.trim()) return { ok: false, error: problem('INVALID_INPUT') };
  if (page.value?.conversationId !== id) return { ok: false, error: problem('CONVERSATION_CHANGED') };
  return { ok: true, value: page.value };
}

const inactivePage = '[hidden],[inert],[aria-hidden="true" i],[data-app-shell-active-page="false"],[data-app-action-timeline-scroll][role="presentation"]';
const transcript = '[data-thread-find-target="conversation"]';
const owner = '[data-conversation-id],[data-chatgpt-conversation-selection-target]';

export function activePage(element: Element) { return !element.closest(inactivePage); }

/** The app can retain a second copy of the chat during client-side navigation. */
export function conversationRoot(doc: Document): Element | null {
  const page = currentPage(doc);
  const id = page.ok ? page.value?.conversationId : null;
  const timeline = '[data-app-action-timeline-scroll][role="region"]';
  function eligible(element: Element) {
    const tagged = element.closest(owner);
    const key = tagged?.getAttribute('data-conversation-id') || tagged?.getAttribute('data-chatgpt-conversation-selection-target');
    return (!key || key === id) && activePage(element);
  }
  // The previous screen may remain connected under a CSS-hidden ancestor after resume.
  // Prefer the most recently mounted active timeline when the same chat appears twice.
  const threads = Array.from(doc.querySelectorAll(transcript)).filter(eligible);
  if (threads.length > 1) {
    const visible = new Visibility();
    const candidates = threads.filter(el => visible.allows(el)).reverse();
    return candidates.find(el => el.closest(owner) && el.closest(timeline)) ??
      candidates.find(el => el.closest(owner)) ?? candidates.find(el => el.closest(timeline)) ?? candidates[0] ?? null;
  }
  return threads.find(el => el.closest(owner)) ?? threads.find(el => el.closest(timeline)) ??
    Array.from(doc.querySelectorAll(timeline)).find(eligible) ?? threads[0] ??
    Array.from(doc.querySelectorAll('main,[role="main"]')).find(eligible) ?? null;
}
