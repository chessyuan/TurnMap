import type { ConversationSnapshot } from '../../shared';
import { inactiveIds, isActive, type CachedMessage, type ConversationRow, type Counts } from './records';
import { DataError, get, requireInput, validId } from './transaction';

type Evidence = NonNullable<ConversationSnapshot['branchSwitch']>;
const conflict = () => new DataError('ORDER_CONFLICT', 'The selected branch does not match the indexed window.');

export function validateSwitch(evidence: Evidence, window: readonly string[]) {
  requireInput(evidence && validId(evidence.previousMessageId) && validId(evidence.nextMessageId), 'Invalid branch evidence.');
  const { previousMessageId: from, nextMessageId: to, predecessorId: parent } = evidence;
  const at = window.indexOf(to);
  requireInput(from !== to && at >= 0 && !window.includes(from) &&
    (parent === undefined || parent === null || (validId(parent) && parent !== from && parent !== to)), 'Invalid branch alternatives.');
  requireInput(parent !== null || at === 0, 'The root cannot have a visible predecessor.');
  if (parent && window.includes(parent)) requireInput(window[at - 1] === parent, 'The visible predecessor disagrees with the branch evidence.');
}

/** Keep the original message and postings under their stable keys. Inactive work is excluded from the byState queue. */
async function moveMessages(tx: IDBTransaction, id: string, ids: readonly string[], selecting: boolean, counts: Counts) {
  const store = tx.objectStore('messages');
  const move = async (key: string) => {
    const message = await get<CachedMessage>(tx, 'messages', [id, key]);
    if (!message) return;
    if (selecting && message.indexState === 'inactive') {
      const { savedState, ...body } = message;
      store.put({ ...body, indexState: savedState });
      counts[savedState]++;
    } else if (!selecting && isActive(message)) {
      store.put({ ...message, indexState: 'inactive', savedState: message.indexState });
      counts[message.indexState]--;
    }
  };
  // A late edit in a long chat can replace thousands of messages in this transaction.
  for (let start = 0; start < ids.length; start += 64) await Promise.all(ids.slice(start, start + 64).map(move));
}

/** Install a known sibling at its proven position before the ordinary DOM window is merged. */
export async function selectBranch(tx: IDBTransaction, row: ConversationRow, counts: Counts, evidence: Evidence, at: number,
  window: ReadonlySet<string>) {
  const { previousMessageId: from, nextMessageId: to, predecessorId: parent } = evidence;
  const active = row.messageIds, state = row.branch;
  const oldAt = active.indexOf(from), nextAt = active.indexOf(to), parentAt = parent ? active.indexOf(parent) : -1;
  const hidden = state?.inactive ?? [];
  if (state?.switchedAt === at && (state.from !== from || state.to !== to)) throw conflict();
  if (nextAt >= 0 && oldAt < 0) {
    if ((parent === null && nextAt !== 0) || (parentAt >= 0 && parentAt + 1 !== nextAt)) throw conflict();
    const fillParent = !!parent && parentAt < 0 && window.has(parent);
    if (fillParent) active.splice(nextAt, 0, parent);
    if (state?.from === from && state.to === to) {
      state.switchedAt = at;
      return fillParent;
    }
    // Even an already indexed destination needs the watermark against late captures of its sibling.
    row.branch = { switchedAt: at, from, to, inactive: inactiveIds(row).has(from) ? hidden : [...hidden, { root: from, ids: [] }] };
    return true;
  }
  if (inactiveIds(row).has(from) || (oldAt >= 0 && nextAt >= 0)) throw conflict();
  let cut = oldAt;
  if (cut < 0) {
    if (!active.length || parent === null) cut = 0;
    else if (parentAt >= 0) cut = parentAt + 1;
    else throw conflict();
  } else if ((parent === null && cut !== 0) || (parentAt >= 0 && parentAt + 1 !== cut)) throw conflict();

  const retired = active.slice(cut);
  const returning = hidden.find(suffix => suffix.root === to);
  const restored = returning?.ids ?? [];
  await Promise.all([moveMessages(tx, row.conversationId, retired, false, counts),
    moveMessages(tx, row.conversationId, restored, true, counts)]);
  const prefix = active.slice(0, cut);
  // The verified immediate predecessor can bridge a hole in an older local index.
  if (parent && parentAt < 0 && window.has(parent)) prefix.push(parent);
  row.messageIds = [...prefix, ...(restored[0] === to ? restored : [to, ...restored])];
  row.branch = { switchedAt: at, from, to, inactive: [...hidden.filter(suffix => suffix !== returning), { root: from, ids: retired }] };
  return true;
}
