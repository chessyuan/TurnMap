import type { ConversationSnapshot } from '../../shared';
import { inactiveIds, isActive, sameOrder, type CachedMessage, type ConversationRow, type Counts } from './records';
import { DataError, get, request, requireInput, scoped, validId } from './transaction';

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
  const path = evidence.verifiedPath;
  if (path === undefined) return;
  requireInput(Array.isArray(path) && path.every(validId) && new Set(path).size === path.length &&
    !path.includes(from) && path.includes(to), 'Invalid verified branch path.');
  requireInput(parent === undefined || (path[path.indexOf(to) - 1] ?? null) === parent, 'The verified path has a different predecessor.');
  const observed = new Set(window);
  requireInput(sameOrder(window, path.filter(id => observed.has(id))), 'The observed window disagrees with the verified path.');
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

/** A legacy active list can interleave siblings. The account path proves order but supplies no bodies. */
async function repairPath(tx: IDBTransaction, row: ConversationRow, counts: Counts, evidence: Evidence, path: readonly string[],
  at: number, window: ReadonlySet<string>) {
  const { previousMessageId: from, nextMessageId: to } = evidence;
  const state = row.branch, onPath = new Set(path);
  const previousPath = state?.verifiedPath;
  if (state?.switchedAt === at && previousPath && !sameOrder(previousPath, path)) throw conflict();
  const keys = await request(tx.objectStore('messages').getAllKeys(scoped(row.conversationId)));
  const stored = new Set(keys.map(key => (key as [string, string])[1]));
  const selected = path.filter(id => stored.has(id) || window.has(id));
  if (state?.from === from && state.to === to && previousPath && sameOrder(previousPath, path) && sameOrder(row.messageIds, selected)) {
    state.switchedAt = at;
    return false;
  }
  const byState = tx.objectStore('messages').index('byState');
  const dormantKeys = await request(byState.getAllKeys([row.conversationId, 'inactive']));
  const dormant = new Set(dormantKeys.map(key => (key as [string, string])[1]));
  const retiring = [...stored].filter(id => !onPath.has(id) && !dormant.has(id));
  const returning = [...dormant].filter(id => onPath.has(id));
  await Promise.all([moveMessages(tx, row.conversationId, retiring, false, counts),
    moveMessages(tx, row.conversationId, returning, true, counts)]);
  const count = (status: string) => request(byState.count([row.conversationId, status]));
  [counts.pending, counts.indexed, counts.failed] = await Promise.all([count('pending'), count('indexed'), count('failed')]);

  // Keep named alternative suffixes intact. Detached bodies without a known ancestor stay independently recoverable.
  const inactive: NonNullable<ConversationRow['branch']>['inactive'] = [];
  const assigned = new Set<string>([from]);
  let oldSuffix: string[] = [], savedPath: readonly string[] | undefined;
  for (const suffix of state?.inactive ?? []) {
    if (onPath.has(suffix.root)) continue;
    const ids = suffix.ids.filter(id => !onPath.has(id) && stored.has(id) && (id !== from || suffix.root === from));
    if (suffix.root === from) { oldSuffix = ids; savedPath = suffix.verifiedPath; }
    else inactive.push({ ...suffix, ids });
    assigned.add(suffix.root);
    for (const id of ids) assigned.add(id);
  }
  const parent = evidence.predecessorId;
  let source = row.messageIds.indexOf(from);
  if (source < 0) {
    const parentAt = parent ? row.messageIds.indexOf(parent) : -1;
    source = parent === null || parentAt >= 0 ? parentAt + 1 : row.messageIds.length;
  }
  for (const id of row.messageIds.slice(source)) {
    if (!onPath.has(id) && stored.has(id) && (!assigned.has(id) || (id === from && !oldSuffix.includes(id)))) {
      oldSuffix.push(id);
      assigned.add(id);
    }
  }
  if (!savedPath && previousPath?.includes(from) && !previousPath.includes(to)) savedPath = previousPath;
  inactive.push({ root: from, ids: oldSuffix, ...(savedPath && { verifiedPath: savedPath }) });
  for (const id of stored) {
    if (!onPath.has(id) && !assigned.has(id)) inactive.push({ root: id, ids: [id] });
  }
  row.messageIds = selected;
  row.branch = { switchedAt: at, from, to, verifiedPath: path, inactive };
  return true;
}

/** Install a known sibling at its proven position before the ordinary DOM window is merged. */
export async function selectBranch(tx: IDBTransaction, row: ConversationRow, counts: Counts, evidence: Evidence, at: number,
  window: ReadonlySet<string>) {
  const { previousMessageId: from, nextMessageId: to, predecessorId: parent } = evidence;
  const active = row.messageIds, state = row.branch;
  const oldAt = active.indexOf(from), nextAt = active.indexOf(to), parentAt = parent ? active.indexOf(parent) : -1;
  const hidden = state?.inactive ?? [];
  if (state?.switchedAt === at && (state.from !== from || state.to !== to)) throw conflict();
  if (evidence.verifiedPath) return repairPath(tx, row, counts, evidence, evidence.verifiedPath, at, window);
  if (nextAt >= 0 && oldAt < 0) {
    if ((parent === null && nextAt !== 0) || (parentAt >= 0 && parentAt + 1 !== nextAt)) throw conflict();
    const fillParent = !!parent && parentAt < 0 && window.has(parent);
    if (fillParent) active.splice(nextAt, 0, parent);
    if (state?.from === from && state.to === to) {
      state.switchedAt = at;
      return fillParent;
    }
    // Even an already indexed destination needs the watermark against late captures of its sibling.
    row.branch = { ...state, switchedAt: at, from, to, inactive: inactiveIds(row).has(from) ? hidden : [...hidden, { root: from, ids: [] }] };
    return true;
  }
  if (inactiveIds(row).has(from) || (oldAt >= 0 && nextAt >= 0)) throw conflict();
  let cut = oldAt;
  if (cut < 0) {
    if (!active.length || parent === null) cut = 0;
    else if (parentAt >= 0) cut = parentAt + 1;
    else if (state?.verifiedPath?.includes(from)) {
      const before = new Set(state.verifiedPath.slice(0, state.verifiedPath.indexOf(from)));
      const firstLater = active.findIndex(id => !before.has(id));
      cut = firstLater < 0 ? active.length : firstLater;
    }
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
  const retiringPath = state?.verifiedPath;
  row.branch = { switchedAt: at, from, to, ...(returning?.verifiedPath && { verifiedPath: returning.verifiedPath }),
    inactive: [...hidden.filter(suffix => suffix !== returning), { root: from, ids: retired, ...(retiringPath && { verifiedPath: retiringPath }) }] };
  return true;
}
