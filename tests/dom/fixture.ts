import { afterEach, beforeEach, vi } from 'vitest';
import type { Window as TestWindow } from 'happy-dom';
import type { ConversationSnapshot, Result } from '../../src/shared';
import { createChatGPTAdapter } from '../../src/content/adapters/chatgpt';

const controllers = new Set<AbortController>();

beforeEach(() => {
  (window as unknown as TestWindow).happyDOM.setURL('https://chatgpt.com/c/example');
  document.head.innerHTML = '<title>Conversation</title>';
  document.body.innerHTML = '<main><div id="thread" role="feed"></div></main>';
});
afterEach(() => {
  for (const controller of controllers) controller.abort();
  controllers.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

export const thread = () => document.querySelector<HTMLElement>('#thread')!;
export function turn(id: string, text: string, role = 'user', position?: number) {
  const article = document.createElement('article');
  article.dataset.turn = role;
  if (position !== undefined) {
    article.setAttribute('aria-posinset', String(position));
    article.setAttribute('aria-setsize', '500');
  }
  const body = document.createElement('div');
  body.dataset.messageAuthorRole = role;
  body.dataset.messageId = id;
  body.textContent = text;
  article.append(body);
  return article;
}
export function controller() {
  const ctrl = new AbortController();
  controllers.add(ctrl);
  return ctrl;
}
export function observe(adapter = createChatGPTAdapter(document), id = 'example') {
  const ctrl = controller();
  const iterator = adapter.observe(id, ctrl.signal)[Symbol.asyncIterator]();
  return { adapter, ctrl, iterator, next: async () => {
    const item = await iterator.next();
    if (item.done) throw new Error('unexpected end');
    if (!item.value.ok) throw new Error(item.value.error.code);
    return item.value.value;
  } };
}
export const ids = (snapshot: ConversationSnapshot) => snapshot.messages.map((message) => message.messageId);
export function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}
export const delivered = () => new Promise<void>((resolve) => setTimeout(resolve, 15));
