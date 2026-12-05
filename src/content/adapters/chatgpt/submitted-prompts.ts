import type { ConversationSnapshot, MessageRef } from '../../../shared';
import { activePage, currentPage } from './page';

const composer = 'form[data-thread-find-composer="true"]';
const sendButton = 'button[data-testid="send-button"],' + composer + ' button[type="submit"]:not([data-composer-voice-start])';
const promptEditor = '#prompt-textarea,' + composer + ' [contenteditable="true"][role="textbox"],' + composer + ' textarea';

/** Only mounted message IDs are retained. The composer is never read. */
export class SubmittedPrompts {
  private previous?: { conversationId: string; ids: readonly string[]; lastUser: string | null };
  private latestAppend?: string;
  private submitted = new Set<string>();
  private pending?: { id: string | null; after: string | null; expires: number };

  constructor(doc: Document) {
    const mark = () => {
      const page = currentPage(doc);
      if (!page.ok) return;
      const id = page.value?.conversationId ?? null;
      if (!id && !/^\/(?:g\/[^/]+\/?)?$/u.test(doc.location.pathname)) return;
      if (id && this.previous?.conversationId !== id) return;
      const after = id ? this.previous?.lastUser ?? null : null;
      this.pending = { id, after, expires: Date.now() + 15_000 };
    };
    doc.addEventListener('click', event => {
      const el = event.target as Element | null;
      const send = el?.closest?.(sendButton);
      if (event.isTrusted && send && !send.matches(':disabled,[aria-disabled="true"],[aria-busy="true"]') && activePage(send)) mark();
      else if (el?.closest?.('a[href]')) delete this.pending;
    }, true);
    doc.addEventListener('keydown', event => {
      const input = (event.target as Element | null)?.closest?.(promptEditor);
      if (event.isTrusted && input && activePage(input) && event.key === 'Enter' && !event.shiftKey &&
        !event.altKey && !event.repeat && !event.isComposing && event.keyCode !== 229) mark();
    }, true);
    doc.defaultView?.addEventListener('pagehide', () => {
      delete this.previous;
      delete this.latestAppend;
      delete this.pending;
      this.submitted.clear();
    });
  }

  observe(snapshot: ConversationSnapshot) {
    const id = snapshot.metadata.conversationId;
    const rows = snapshot.messages;
    const previous = this.previous?.conversationId === id ? this.previous.ids : undefined;
    if (!snapshot.branchSwitch && !snapshot.branchCheck && previous?.length === rows.length &&
      previous.every((key, i) => key === rows[i]!.messageId)) return;
    const ids = rows.map(row => row.messageId);
    const users = rows.filter(row => row.role === 'user');
    const next = users.at(-1);
    const shifted = previous?.length && previous[0] !== ids[0];
    if (!previous || shifted || snapshot.branchSwitch || snapshot.branchCheck) {
      this.submitted.clear();
      delete this.latestAppend;
    } else if (previous.every((key, i) => key === ids[i])) {
      // A single uninterrupted tail append can also be recognized without a composer gesture.
      if (previous.length && ids.length > previous.length) {
        for (const row of rows.slice(previous.length)) if (row.role === 'user') this.latestAppend = row.messageId;
      }
    } else {
      const mounted = new Set(ids);
      for (const key of this.submitted) if (!mounted.has(key)) this.submitted.delete(key);
      if (this.latestAppend && !mounted.has(this.latestAppend)) delete this.latestAppend;
    }
    this.previous = { conversationId: id, ids, lastUser: next?.messageId ?? null };
    const pending = this.pending;
    if (!pending) return;
    if (pending.expires < Date.now() || pending.id && pending.id !== id || shifted || snapshot.branchSwitch || snapshot.branchCheck) {
      delete this.pending;
      return;
    }
    // On the new-chat URL the send precedes the conversation ID. On an existing chat its
    // previous submitted user must still be the immediate predecessor in the mounted window.
    if (next && (pending.after === null ? users.length === 1 : users.at(-2)?.messageId === pending.after)) {
      this.submitted.add(next.messageId);
      delete this.pending;
    }
  }

  has(target: MessageRef) {
    return this.previous?.conversationId === target.conversationId &&
      (this.latestAppend === target.messageId || this.submitted.has(target.messageId));
  }
}
