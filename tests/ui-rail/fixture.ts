import { mountRail } from '../../src/content/ui/rail';
import type {
  ConversationIndex, MessageRef, MessageRepository, NavigationItem, NavigationService, Result,
} from '../../src/shared';

const conversationId = 'rail-fixture';
const examples = [
  '怎样在长对话里找回之前的问题？',
  '如果消息高度不同，阅读位置应该怎样判断？',
  '请给我一个可以直接验证的例子。',
  '能再展开说明上一个回答吗？',
];

/** A cold, cancellable stream of the most recent fixture observation. */
function feed<T>(initial: T) {
  let value = initial;
  let version = 1;
  let wake: (() => void) | undefined;
  let closed = false;
  return {
    publish(next: T) { value = next; version++; wake?.(); },
    closed: () => closed,
    async *watch(signal: AbortSignal): AsyncIterable<Result<T>> {
      const stop = () => wake?.();
      signal.addEventListener('abort', stop, { once: true });
      let seen = 0;
      try {
        while (!signal.aborted) {
          if (seen === version) await new Promise<void>((resolve) => { wake = resolve; });
          if (signal.aborted) break;
          seen = version;
          yield { ok: true, value };
        }
      } finally {
        signal.removeEventListener('abort', stop);
        closed = true;
      }
    },
  };
}

function start(count: number, mixed: boolean, legacy = false, nativeLinks = false) {
  const port = document.createElement('main');
  port.style.cssText = 'position:fixed;inset:64px 15% 48px;overflow:auto;overflow-anchor:none;scroll-behavior:auto';
  const anchors = new Map<string, HTMLElement>();
  const messages: NavigationItem[] = [];
  for (let i = 0; i < count; i++) {
    const role = mixed && i % 2 === 1 ? 'assistant' : 'user';
    const messageId = 'msg-' + i;
    const preview = (role === 'user' ? examples[i % examples.length] : '这是一段测试用的回答。') + ' #' + (i + 1);
    messages.push({ conversationId, messageId, role, preview, bookmark: null });
    const article = document.createElement('article');
    article.style.height = (role === 'assistant' ? 400 + (i % 3) * 110 : 70 + (i % 5) * 16) + 'px';
    article.textContent = preview;
    port.append(article);
    anchors.set(messageId, article);
  }
  const tail = document.createElement('div');
  tail.style.height = '75dvh';
  port.append(tail);
  document.body.append(port);
  const host = document.createElement('div');
  document.body.append(host);
  const shadow = host.attachShadow({ mode: 'open' });
  const scope = new AbortController();
  let version = 1;
  const index = feed<ConversationIndex | null>({
    metadata: { conversationId, url: 'https://turnmap.example/fixture', title: null },
    conversationId, revision: 1, messageCount: count, historyStartReached: true, items: messages,
  });
  const reading = feed<MessageRef | null>(null);
  const calls: MessageRef[] = [];
  const signals: (AbortSignal | undefined)[] = [];
  let mode: 'success' | 'missing' | 'hold' | 'stationary' = 'success';
  let release: ((fail: boolean) => void) | undefined;
  const repository: Pick<MessageRepository, 'watchIndex'> = {
    watchIndex(id, signal) {
      if (id !== conversationId) throw new Error('wrong fixture conversation');
      return index.watch(signal);
    },
  };

  function readAt(index: number, extra = 1) {
    const target = anchors.get('msg-' + index)!;
    const bounds = port.getBoundingClientRect();
    port.scrollTop += target.getBoundingClientRect().top - (bounds.top + bounds.height * 0.28) + extra;
  }
  const navigation: Pick<NavigationService, 'locate' | 'watchReading' | 'messageLink'> = {
    ...(nativeLinks && { messageLink: (target: MessageRef) => 'https://turnmap.example/fixture#' + target.messageId }),
    ...(!legacy && {
      watchReading(id: string, signal: AbortSignal) {
        if (id !== conversationId) throw new Error('wrong reading conversation');
        // Only the test provider owns the synthetic page and its physical reading line.
        const observe = () => {
          const bounds = port.getBoundingClientRect();
          const line = bounds.top + bounds.height * 0.28;
          let selected: MessageRef | null = null;
          for (const [messageId, element] of anchors) {
            if (element.getBoundingClientRect().top > line) break;
            selected = { conversationId, messageId };
          }
          reading.publish(selected);
        };
        port.addEventListener('scroll', observe, { passive: true, signal });
        observe();
        return reading.watch(signal);
      },
    }),
    async locate(ref, signal): Promise<Result<void>> {
      calls.push({ ...ref });
      signals.push(signal);
      if (mode === 'hold') {
        // Deliberately misbehaving transport. A superseded success must still be ignored by the UI.
        if (await new Promise<boolean>((resolve) => { release = resolve; })) throw new Error('Late fixture failure');
        return { ok: true, value: undefined };
      }
      if (mode === 'missing' || !anchors.has(ref.messageId)) {
        return { ok: false, error: { code: 'NOT_RENDERED', message: 'Fixture target unavailable' } };
      }
      if (mode !== 'stationary') readAt(Number(ref.messageId.slice(4)));
      return { ok: true, value: undefined };
    },
  };
  const rail = mountRail(shadow, conversationId, { repository, navigation }, scope.signal);
  return {
    readAt, calls, abort: () => scope.abort(), closed: () => index.closed() && (legacy || reading.closed()),
    setPreferences: rail.setPreferences,
    mode(value: typeof mode) { mode = value; },
    release: (fail = false) => release?.(fail),
    wasAborted: (index: number) => signals[index]?.aborted,
    reportReading: reading.publish,
    publish(items: readonly NavigationItem[] | null, id = conversationId, revision = version + 1) {
      index.publish(items === null ? null : {
        conversationId: id, metadata: { conversationId: id, url: location.href, title: null },
        items, revision, messageCount: items.length, historyStartReached: true,
      });
      version++;
    },
    messages,
  };
}

declare global {
  interface Window {
    startRailFixture: typeof start;
    railFixture: ReturnType<typeof start>;
  }
}
window.startRailFixture = start;
