import type { ConversationSnapshot, MessageRepository } from '../shared';

/** Keep only observed, unacknowledged windows for the lifetime of this document and route. */
export function pageCapture(
  persist: MessageRepository['applySnapshot'],
  publish: (snapshot: ConversationSnapshot) => void,
  send: (windows: readonly ConversationSnapshot[]) => void,
) {
  let pending: ConversationSnapshot[] = [];
  let checking: number | undefined;

  function observe(snapshot: ConversationSnapshot) {
    if (snapshot.branchCheck) {
      // The page changed versions without an anchor. Only branchCapture can verify this selection.
      checking = snapshot.observedAt;
      pending = [];
    } else if (snapshot.messages.length) {
      if (checking !== undefined && snapshot.branchSwitch) {
        pending = [];
        checking = undefined;
      }
      const last = pending.at(-1);
      if (last && !snapshot.branchSwitch && !last.branchSwitch &&
          snapshot.historyStartReached === last.historyStartReached && snapshot.messages.length === last.messages.length &&
          snapshot.messages.every((message, i) => message.messageId === last.messages[i]!.messageId)) {
        // The body can stream many times while one write is in flight. Keep its original ordering anchor.
        pending[pending.length - 1] = { ...snapshot, placement: last.placement };
      } else pending.push(snapshot);
    }
    publish(snapshot);
  }

  const applySnapshot: MessageRepository['applySnapshot'] = async (snapshot, signal) => {
    const result = await persist(snapshot, signal);
    if (signal?.aborted) return result;
    pending = pending.filter(window => window.observedAt > snapshot.observedAt);
    if (result.ok && checking !== undefined && snapshot.observedAt >= checking) checking = undefined;
    return result;
  };

  function finish() {
    if (checking === undefined && pending.length) send(pending);
    pending = [];
  }
  return { observe, applySnapshot, finish };
}
