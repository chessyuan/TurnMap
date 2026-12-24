import type { ChatGPTAdapter } from '../../../shared';
import { snapshotStream } from '../../observers/stream';
import { readingStream } from '../../observers/reading';
import { watchWindows } from '../../observers/windows';
import { boundPage, currentPage, problem } from './page';
import { cancelJump, revealMessage, type ReadMessageOrder } from './reveal';
import { nativeMessageLink } from './native-navigation';
import { readEarlierWindow } from './scroll';
import { SubmittedPrompts } from './submitted-prompts';
import type { NodeOwners } from './turns';

interface PageState {
  owners: NodeOwners;
  activeReads: Set<string>;
  lastObserved: number;
  submitted: SubmittedPrompts;
}

const pages = new WeakMap<Document, PageState>();

export function createChatGPTAdapter(doc: Document, readOrder?: ReadMessageOrder): ChatGPTAdapter {
  const state = pages.get(doc) ?? {
    owners: new WeakMap(), activeReads: new Set<string>(), lastObserved: 0, submitted: new SubmittedPrompts(doc),
  };
  pages.set(doc, state);
  const { owners, activeReads } = state;
  // A cached index or a directory response may arrive before the new page has any turns.
  // Only the live observer can distinguish that initial gap from a later virtual-list unmount.
  let capture: { id: string; firstWindow?: Promise<boolean> } | undefined;
  const timestamp = () => (state.lastObserved = Math.max(Date.now(), state.lastObserved + 1));
  return {
    supportsHeadingTargets: true,
    messageLink(target) { return nativeMessageLink(doc, target); },
    watchReading(id, signal) { return readingStream(doc, id, owners, signal); },
    async currentConversation(signal) { return currentPage(doc, signal); },
    observe(id, signal, onObserved) {
      return snapshotStream((emit, fail) => {
        let finish!: (mounted: boolean) => void;
        const session = { id, firstWindow: new Promise<boolean>(resolve => { finish = resolve; }) };
        // Keep the primary observer for its lifetime. One-shot branch checks
        // must not reopen the wait or cancel a click when their iterator closes.
        capture ??= session;
        let frame: number | undefined;
        const stop = watchWindows(doc, id, owners, timestamp, signal, snapshot => {
          if (capture === session && snapshot.messages.length && frame === undefined) {
            // DOM insertion precedes the list's layout and scroll handler registration.
            frame = doc.defaultView!.requestAnimationFrame(() => {
              if (capture === session) delete capture.firstWindow;
              finish(true);
            });
          }
          state.submitted.observe(snapshot);
          onObserved?.(snapshot);
          emit(snapshot);
        }, fail);
        return () => {
          if (frame !== undefined) doc.defaultView!.cancelAnimationFrame(frame);
          if (capture === session) capture = undefined;
          finish(false);
          stop();
        };
      });
    },
    async readOlder(id, signal) {
      const page = boundPage(doc, id, signal);
      if (!page.ok) return page;
      if (activeReads.has(id)) return { ok: false, error: problem('BUSY') };
      cancelJump(doc);
      activeReads.add(id);
      try {
        return await readEarlierWindow(doc, id, owners, timestamp, signal);
      } finally {
        activeReads.delete(id);
      }
    },
    reveal(target, signal) {
      return revealMessage(doc, target, owners, signal, readOrder, state.submitted.has(target),
        capture?.id === target.conversationId ? capture.firstWindow : undefined);
    },
  };
}
