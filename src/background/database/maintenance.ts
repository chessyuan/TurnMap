import type { MessageRef, TopicGroup } from '../../shared';
import { buildDocument, markdownFields, type SearchDocument } from '../../shared/indexing/document';
import type { Span } from '../../shared/indexing/text';
import { Connection, conversation, outcome, touch } from './connection';
import { coverage, isActive, type CachedMessage, type Counts, type Coverage, type StoredMessage } from './records';
import { get, request, requireFound, requireInput, scoped, validId } from './transaction';

export function maintenance(io: Connection, analyze: typeof buildDocument) {
  const getCoverage = (id: string, signal?: AbortSignal) => io.read(['conversations', 'indexMetadata'], signal, async (tx) =>
    coverage(await conversation(tx, id), requireFound(await get<Counts>(tx, 'indexMetadata', id))));

  const runIndexBatch = (id: string, limit = 64, signal?: AbortSignal) => io.write(id, signal, async (tx) => {
    requireInput(Number.isInteger(limit) && limit >= 1 && limit <= 256, 'Invalid indexing batch size.');
    const row = await conversation(tx, id);
    const counts = requireFound(await get<Counts>(tx, 'indexMetadata', id));
    const messages = tx.objectStore('messages');
    const queued: StoredMessage[] = await request(messages.index('byState').getAll([id, 'pending'], limit));
    for (const message of queued) {
      let document;
      try { document = analyze(message, message.sourceFields); }
      catch {
        message.indexState = 'failed';
        counts.failed++;
        counts.pending--;
        messages.put(message);
        continue;
      }
      const { fields, ...postings } = document;
      tx.objectStore('searchDocuments').put(postings);
      message.indexFields = fields;
      message.indexState = 'indexed';
      counts.indexed++;
      counts.pending--;
      messages.put(message);
    }
    if (queued.length) { touch(tx, row); tx.objectStore('indexMetadata').put(counts); }
    return outcome(coverage(row, counts), queued.length > 0);
  });

  const resumeIndex = async (id: string, signal?: AbortSignal) => {
    let result = await runIndexBatch(id, 64, signal);
    while (result.ok && result.value.pendingCount > 0) result = await runIndexBatch(id, 64, signal);
    return result;
  };

  const queueFailed = (id: string, signal?: AbortSignal) => io.write(id, signal, async (tx) => {
    const row = await conversation(tx, id);
    const counts = requireFound(await get<Counts>(tx, 'indexMetadata', id));
    const messages = tx.objectStore('messages');
    const failed: StoredMessage[] = await request(messages.index('byState').getAll([id, 'failed']));
    for (const message of failed) messages.put({ ...message, indexState: 'pending' });
    if (failed.length) {
      counts.failed -= failed.length;
      counts.pending += failed.length;
      tx.objectStore('indexMetadata').put(counts);
      touch(tx, row);
    }
    return outcome(coverage(row, counts), failed.length > 0);
  });

  const remove = (id: string, ids: readonly string[], asOf: number, authoritative: boolean, signal?: AbortSignal) =>
    io.write(id, signal, async (tx) => {
      requireInput(Array.isArray(ids) && ids.every(validId) && Number.isSafeInteger(asOf) && asOf >= 0, 'Invalid deletion evidence.');
      const row = await conversation(tx, id);
      if ((row.clearedAt !== undefined && asOf <= row.clearedAt) || (row.branch && asOf <= row.branch.switchedAt)) return outcome(0);
      const counts = requireFound(await get<Counts>(tx, 'indexMetadata', id));
      const input = new Set(ids);
      const prior = row.authoritative;
      if (authoritative && prior && prior.at >= asOf) {
        if (prior.at === asOf) requireInput(input.size === prior.ids.length && prior.ids.every((key) => input.has(key)),
          'Conflicting authoritative lists at one time.');
        return outcome(0);
      }
      const protectedIds = prior && prior.at > asOf ? new Set(prior.ids) : undefined;
      if (authoritative) row.authoritative = { at: asOf, ids: [...input] };
      const candidates = authoritative ? row.messageIds.filter((key) => !input.has(key)) : [...input];
      const removed = new Set<string>();
      await Promise.all(candidates.map(async (messageId) => {
        if (protectedIds?.has(messageId)) return;
        const key = [id, messageId];
        const [old, seen, tomb] = await Promise.all([get<CachedMessage>(tx, 'messages', key),
          get<{ observedAt: number }>(tx, 'observations', key), get<{ deletedAt: number }>(tx, 'tombstones', key)]);
        if (Math.max(old?.observedAt ?? -1, seen?.observedAt ?? -1) > asOf || (tomb && tomb.deletedAt >= asOf)) return;
        tx.objectStore('tombstones').put({ conversationId: id, messageId, deletedAt: asOf });
        if (!old) return;
        for (const store of ['messages', 'searchDocuments', 'observations', 'bookmarks']) tx.objectStore(store).delete(key);
        tx.objectStore('headingBookmarks').delete(scoped(id, messageId));
        if (isActive(old)) counts[old.indexState]--;
        removed.add(messageId);
      }));
      if (removed.size) {
        const topics: TopicGroup[] = await request(tx.objectStore('topicGroups').getAll(scoped(id)));
        for (const group of topics) {
          const messageIds = group.messageIds.filter((key) => !removed.has(key));
          if (messageIds.length !== group.messageIds.length) tx.objectStore('topicGroups').put({ ...group, messageIds });
        }
        row.messageIds = row.messageIds.filter((key) => !removed.has(key));
        if (row.branch?.verifiedPath) row.branch.verifiedPath = row.branch.verifiedPath.filter(key => !removed.has(key));
        for (const suffix of row.branch?.inactive ?? []) {
          suffix.ids = suffix.ids.filter(key => !removed.has(key));
          if (suffix.verifiedPath) suffix.verifiedPath = suffix.verifiedPath.filter(key => !removed.has(key));
        }
        tx.objectStore('indexMetadata').put(counts);
        touch(tx, row);
      } else if (authoritative) tx.objectStore('conversations').put(row);
      return outcome(removed.size, removed.size > 0);
    });

  return {
    getCoverage, runIndexBatch, resumeIndex,
    setMessageFields: (target: MessageRef, expectedText: string, fields: SearchDocument['fields'], signal?: AbortSignal) =>
      io.write(target.conversationId, signal, async (tx) => {
        requireInput(validId(target.messageId), 'Invalid message ID.');
        const row = await conversation(tx, target.conversationId), key = [target.conversationId, target.messageId];
        const stored = await get<CachedMessage>(tx, 'messages', key);
        const message = requireFound(isActive(stored) ? stored : undefined);
        requireInput(message.text === expectedText, 'Field offsets refer to a different text.');
        const boundary = (n: number) => n === 0 || n === expectedText.length ||
          !(expectedText.charCodeAt(n) >= 0xdc00 && expectedText.charCodeAt(n) <= 0xdfff &&
            expectedText.charCodeAt(n - 1) >= 0xd800 && expectedText.charCodeAt(n - 1) <= 0xdbff);
        const sorted = (spans: Span[]) => {
          requireInput(Array.isArray(spans) && spans.every((s) => s && Number.isSafeInteger(s.start) &&
            Number.isSafeInteger(s.end) && s.start >= 0 && s.end > s.start && s.end <= expectedText.length &&
            boundary(s.start) && boundary(s.end)),
          'Invalid field offsets.');
          return spans.map(({ start, end }) => ({ start, end })).sort((a, b) => a.start - b.start || a.end - b.end);
        };
        const sourceFields = { heading: sorted(fields?.heading), code: sorted(fields?.code) };
        if (JSON.stringify(message.sourceFields ?? markdownFields(message.text)) === JSON.stringify(sourceFields)) return outcome(undefined);
        const counts = requireFound(await get<Counts>(tx, 'indexMetadata', target.conversationId));
        if (message.indexState === 'indexed') tx.objectStore('searchDocuments').delete(key);
        counts[message.indexState]--;
        counts.pending++;
        delete message.indexFields;
        tx.objectStore('messages').put({ ...message, sourceFields, indexState: 'pending' });
        tx.objectStore('indexMetadata').put(counts);
        touch(tx, row);
        return outcome(undefined, true);
      }),
    async retryFailed(id: string, signal?: AbortSignal) {
      const queued = await queueFailed(id, signal);
      return queued.ok ? resumeIndex(id, signal) : queued;
    },
    async recoverIndexes(signal?: AbortSignal) {
      const queued = await io.read(['indexMetadata'], signal, async (tx) => {
        const counts: Counts[] = await request(tx.objectStore('indexMetadata').getAll());
        return counts.filter((row) => row.pending > 0).map((row) => row.conversationId);
      });
      if (!queued.ok) return queued;
      const recovered: Coverage[] = [];
      for (const id of queued.value) {
        const result = await resumeIndex(id, signal);
        if (!result.ok && result.error.code !== 'NOT_FOUND') return result;
        if (result.ok) recovered.push(result.value);
      }
      return { ok: true as const, value: recovered };
    },
    getMessageIndexState(target: MessageRef, signal?: AbortSignal) {
      return io.read(['messages'], signal, async (tx) => {
        requireInput(validId(target.conversationId) && validId(target.messageId), 'Invalid message ID.');
        const row = await get<CachedMessage>(tx, 'messages', [target.conversationId, target.messageId]);
        return isActive(row) ? (row.indexState === 'pending' ? 'loaded' as const : row.indexState) : null;
      });
    },
    deleteMessages: (id: string, ids: readonly string[], asOf: number, signal?: AbortSignal) => remove(id, ids, asOf, false, signal),
    reconcileMessageIds: (id: string, authoritativeIds: readonly string[], asOf: number, signal?: AbortSignal) =>
      remove(id, authoritativeIds, asOf, true, signal),
    deleteConversation: (id: string, signal?: AbortSignal) => io.write(id, signal, async (tx) => {
      const exists = await request(tx.objectStore('conversations').getKey(id));
      for (const store of ['messages', 'bookmarks', 'headingBookmarks', 'topicGroups', 'searchDocuments', 'observations', 'tombstones', 'conversationTemplates']) {
        tx.objectStore(store).delete(scoped(id));
      }
      tx.objectStore('indexMetadata').delete(id);
      tx.objectStore('conversations').delete(id);
      return outcome(undefined, exists !== undefined);
    }),
  };
}
