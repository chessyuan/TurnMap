import type { ChatGPTAdapter } from '../../../shared';
import { snapshotStream } from '../../observers/stream';
import { readingStream } from '../../observers/reading';
import { watchWindows } from '../../observers/windows';
import { boundPage, currentPage, problem } from './page';
import { cancelJump, revealMessage, type ReadMessageOrder } from './reveal';
import { nativeMessageLink } from './native-navigation';
import { readEarlierWindow } from './scroll';
import type { NodeOwners } from './turns';

interface PageState {
  owners: NodeOwners;
  activeReads: Set<string>;
  lastObserved: number;
}

const pages = new WeakMap<Document, PageState>();

export function createChatGPTAdapter(doc: Document, readOrder?: ReadMessageOrder): ChatGPTAdapter {
  const state = pages.get(doc) ?? { owners: new WeakMap(), activeReads: new Set<string>(), lastObserved: 0 };
  pages.set(doc, state);
  const { owners, activeReads } = state;
  const timestamp = () => (state.lastObserved = Math.max(Date.now(), state.lastObserved + 1));
  return {
    supportsHeadingTargets: true,
    messageLink(target) { return nativeMessageLink(doc, target); },
    watchReading(id, signal) { return readingStream(doc, id, owners, signal); },
    async currentConversation(signal) { return currentPage(doc, signal); },
    observe(id, signal) {
      return snapshotStream((emit, fail) => watchWindows(doc, id, owners, timestamp, signal, emit, fail));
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
    reveal(target, signal) { return revealMessage(doc, target, owners, signal, readOrder); },
  };
}
