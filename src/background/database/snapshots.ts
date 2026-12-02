import type { ConversationSnapshot, MessageHeading } from '../../shared';
import { titleKeys } from '../../shared/indexing/text';
import { selectBranch, validateSwitch } from './branches';
import { outcome, touch } from './connection';
import { allIndexesClearedAt, emptyCounts, inactiveIds, isActive, summary, type CachedMessage, type ConversationRow, type Counts } from './records';
import { DataError, get, requireFound, requireInput, validId } from './transaction';

const conflict = () => new DataError('ORDER_CONFLICT', 'The observed window cannot be placed reliably.');

function validateHeadings(headings: readonly MessageHeading[]) {
  requireInput(Array.isArray(headings), 'Invalid message headings.');
  const ids = new Set<string>();
  for (const heading of headings) {
    requireInput(heading && validId(heading.id) && !ids.has(heading.id) && Number.isInteger(heading.level) &&
      heading.level >= 1 && heading.level <= 6 && typeof heading.text === 'string', 'Invalid or duplicate heading.');
    ids.add(heading.id);
  }
}

function sameHeadings(left: readonly MessageHeading[] | undefined, right: readonly MessageHeading[]) {
  return left?.length === right.length && right.every(({ id, level, text }, i) =>
    id === left[i]!.id && level === left[i]!.level && text === left[i]!.text);
}

function mergeOrder(old: string[], incoming: string[], placement: ConversationSnapshot['placement']) {
  if (!incoming.length) return old;
  const positions = new Map(old.map((id, i) => [id, i]));
  const anchors = incoming.filter((id) => positions.has(id));
  if (placement.kind !== 'overlap') {
    const anchor = positions.get(placement.anchorId);
    if (anchor === undefined || incoming.includes(placement.anchorId)) throw conflict();
    if (anchors.some((id) => placement.kind === 'before' ? positions.get(id)! >= anchor : positions.get(id)! <= anchor)) throw conflict();
    if (!anchors.length) {
      const at = anchor + (placement.kind === 'after' ? 1 : 0);
      return [...old.slice(0, at), ...incoming, ...old.slice(at)];
    }
    incoming = placement.kind === 'before' ? [...incoming, placement.anchorId] : [placement.anchorId, ...incoming];
  }
  if (!old.length) return incoming;
  if (!anchors.length) throw conflict();
  const result: string[] = [];
  let oldAt = 0, newAt = 0;
  for (let i = 0; i <= incoming.length; i++) {
    const pos = i === incoming.length ? old.length : positions.get(incoming[i]!);
    if (pos === undefined) continue;
    if (pos < oldAt || (pos > oldAt && i > newAt)) throw conflict();
    for (let j = oldAt; j < pos; j++) result.push(old[j]!);
    for (let j = newAt; j < i; j++) result.push(incoming[j]!);
    if (i < incoming.length) result.push(incoming[i]!);
    oldAt = pos + 1;
    newAt = i + 1;
  }
  return result;
}

function mergePathWindow(row: ConversationRow, visible: string[], placement: ConversationSnapshot['placement']) {
  const path = row.branch?.verifiedPath;
  if (path) {
    const positions = new Map(path.map((id, i) => [id, i]));
    // New messages may already have extended the tip since the complete path was read.
    const firstExtra = row.messageIds.findIndex(id => !positions.has(id));
    const tail = firstExtra < 0 ? [] : row.messageIds.slice(firstExtra);
    if (tail.every(id => !positions.has(id)) && visible.every(id => positions.has(id))) {
      let last = -1;
      for (const id of visible) {
        const position = positions.get(id)!;
        if (position <= last) throw conflict();
        last = position;
      }
      if (visible.length && placement.kind !== 'overlap') {
        const anchor = positions.get(placement.anchorId);
        if (anchor === undefined) {
          if (placement.kind !== 'before' || !tail.includes(placement.anchorId)) throw conflict();
        } else if (placement.kind === 'before' ? last >= anchor : positions.get(visible[0]!)! <= anchor) throw conflict();
      }
      const loaded = new Set([...row.messageIds, ...visible]);
      return [...path.filter(id => loaded.has(id)), ...tail];
    }
  }
  return mergeOrder(row.messageIds, visible, placement);
}

export async function ingest(tx: IDBTransaction, snapshot: ConversationSnapshot) {
  const { metadata, observedAt, placement, historyStartReached } = snapshot;
  const id = metadata.conversationId;
  requireInput(validId(id) && validId(metadata.url) && (metadata.title === null || typeof metadata.title === 'string') &&
    Number.isSafeInteger(observedAt) && observedAt >= 0 && typeof historyStartReached === 'boolean' && Array.isArray(snapshot.messages) &&
    (placement?.kind === 'overlap' || (['before', 'after'].includes(placement?.kind) && validId(placement.anchorId))), 'Invalid snapshot.');
  const unique = new Set<string>();
  for (const m of snapshot.messages) {
    requireInput(m && typeof m === 'object' && m.conversationId === id && validId(m.messageId) && !unique.has(m.messageId) &&
      ['user', 'assistant'].includes(m.role) && ['final', 'streaming', 'unknown'].includes(m.state) &&
      typeof m.text === 'string', 'Invalid or duplicate message in window.');
    if (m.headings !== undefined) validateHeadings(m.headings);
    unique.add(m.messageId);
  }
  const evidence = snapshot.branchSwitch;
  if (evidence !== undefined) validateSwitch(evidence, [...unique]);
  const previous = await get<ConversationRow>(tx, 'conversations', id);
  const clearedAt = previous ? previous.clearedAt : await get<number>(tx, 'profileSettings', allIndexesClearedAt);
  if (evidence?.verifiedPath && ((clearedAt !== undefined && observedAt <= clearedAt) ||
    (previous && observedAt < Math.max(previous.urlObservedAt, previous.branch?.switchedAt ?? 0)))) throw conflict();
  if (clearedAt !== undefined && observedAt <= clearedAt) {
    if (previous) return outcome(summary(previous));
    throw new DataError('ORDER_CONFLICT', 'The captured window predates the last index clear.');
  }
  if (previous?.branch && (observedAt < previous.branch.switchedAt ||
    (observedAt === previous.branch.switchedAt && !evidence))) return outcome(summary(previous));
  const row: ConversationRow = previous ?? { conversationId: id, title: metadata.title, url: metadata.url,
    titleObservedAt: metadata.title === null ? -1 : observedAt, urlObservedAt: observedAt, epoch: crypto.randomUUID(),
    revision: 0, historyStartReached: false, messageIds: [], topicOrder: [], titleKeys: titleKeys(id, metadata.title),
    ...(clearedAt === undefined ? {} : { clearedAt }) };
  const counts = previous ? requireFound(await get<Counts>(tx, 'indexMetadata', id)) : emptyCounts(id);
  const lastSwitch = row.branch?.switchedAt;
  const switched = evidence ? await selectBranch(tx, row, counts, evidence, observedAt, unique) : false;
  if (row.branch) {
    const hidden = inactiveIds(row);
    if (snapshot.messages.some(m => hidden.has(m.messageId)) ||
      (!evidence && placement.kind !== 'overlap' && hidden.has(placement.anchorId))) throw conflict();
  }
  let changed = !previous || switched, countsChanged = !previous || switched;
  const confirmed = row.authoritative && row.authoritative.at >= observedAt ? new Set(row.authoritative.ids) : undefined;
  const window = await Promise.all(snapshot.messages.map(async (m) => {
    if (confirmed && !confirmed.has(m.messageId)) return null;
    const key = [id, m.messageId];
    const [old, tombstone, seen] = await Promise.all([
      get<CachedMessage>(tx, 'messages', key), get<{ deletedAt: number }>(tx, 'tombstones', key),
      get<{ observedAt: number }>(tx, 'observations', key),
    ]);
    if (old && !isActive(old)) throw conflict();
    if (tombstone && tombstone.deletedAt >= observedAt) return null;
    if (tombstone) tx.objectStore('tombstones').delete(key);
    const watermark = Math.max(old?.observedAt ?? -1, seen?.observedAt ?? -1);
    if (old && (watermark > observedAt || (old.state === 'final' && m.state === 'streaming'))) return m.messageId;
    const sameMessage = old && old.role === m.role && old.text === m.text && old.state === m.state;
    if (sameMessage && (m.headings === undefined || sameHeadings(old.headings, m.headings))) {
      if (observedAt > watermark) tx.objectStore('observations').put({ conversationId: id, messageId: m.messageId, observedAt });
      return m.messageId;
    }
    const firstOutline = sameMessage && old.headings === undefined && m.headings !== undefined;
    if (old && observedAt === watermark && !firstOutline && !(m.state === 'final' && old.state !== 'final')) return m.messageId;
    const contentChanged = !old || old.text !== m.text || old.role !== m.role;
    const indexState = contentChanged ? 'pending' : old.indexState;
    const headings = m.headings ?? old?.headings;
    tx.objectStore('messages').put({ conversationId: id, messageId: m.messageId, role: m.role, text: m.text, state: m.state,
      observedAt, indexState, ...(headings === undefined ? {} : { headings }),
      ...(old?.sourceFields && m.text === old.text ? { sourceFields: old.sourceFields } : {}),
      ...(!contentChanged && old.indexFields ? { indexFields: old.indexFields } : {}) });
    if (contentChanged) {
      if (old) counts[old.indexState]--;
      if (old?.indexState === 'indexed') tx.objectStore('searchDocuments').delete(key);
      counts.pending++;
      countsChanged = true;
    }
    changed = true;
    return m.messageId;
  }));
  const visible = window.filter((key): key is string => key !== null);
  if (evidence && (!visible.includes(evidence.nextMessageId) || (evidence.verifiedPath && visible.length !== unique.size) ||
    (evidence.predecessorId && unique.has(evidence.predecessorId) && !visible.includes(evidence.predecessorId)))) throw conflict();
  row.messageIds = mergePathWindow(row, visible, evidence ? { kind: 'overlap' } : placement);
  const start = historyStartReached && (visible.length > 0 || (!snapshot.messages.length && !row.messageIds.length));
  const verified = row.branch?.verifiedPath;
  const reached = verified ? row.messageIds.includes(verified[0]!) : start || row.historyStartReached;
  if (reached !== row.historyStartReached) { row.historyStartReached = reached; changed = true; }
  const newerTitle = metadata.title !== null && (observedAt > row.titleObservedAt || row.title === null);
  if (newerTitle && (row.title !== metadata.title || !row.titleKeys.length)) {
    const keys = titleKeys(id, metadata.title);
    changed ||= row.title !== metadata.title || keys.length > 0;
    Object.assign(row, { title: metadata.title, titleKeys: keys });
  }
  const advanceTitle = newerTitle && observedAt > row.titleObservedAt;
  if (advanceTitle) row.titleObservedAt = observedAt;
  const advanceUrl = observedAt > row.urlObservedAt;
  if (advanceUrl) {
    if (row.url !== metadata.url) { Object.assign(row, { url: metadata.url }); changed = true; }
    row.urlObservedAt = observedAt;
  }
  if (changed) touch(tx, row);
  else if (advanceTitle || advanceUrl || row.branch?.switchedAt !== lastSwitch) tx.objectStore('conversations').put(row);
  if (countsChanged) tx.objectStore('indexMetadata').put(counts);
  return outcome(summary(row), changed);
}
