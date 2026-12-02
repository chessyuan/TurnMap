import type { MessageRef, PromptTemplate, TopicGroup } from '../../shared';
import { Connection, conversation, outcome, touch } from './connection';
import { activeOrder, sameOrder, summary, type ConversationRow } from './records';
import { DataError, get, request, requireFound, requireInput, scoped, validId } from './transaction';

function displayOrder(ids: string[], saved?: readonly string[]): string[] {
  if (!saved?.length) return ids;
  const remaining = new Set(ids);
  const ordered: string[] = [];
  for (const id of saved) {
    if (remaining.delete(id)) ordered.push(id);
  }
  return [...ordered, ...remaining];
}

async function topicOrder(tx: IDBTransaction, row: ConversationRow): Promise<string[]> {
  // v1/v2 listed groups in primary-key order. Membership arrays can be large.
  const keys = await request(tx.objectStore('topicGroups').getAllKeys(scoped(row.conversationId)));
  return displayOrder(keys.map(key => (key as [string, string])[1]), row.topicOrder);
}

export async function readTopics(tx: IDBTransaction, id: string, order?: readonly string[], active?: ReadonlyMap<string, number>): Promise<TopicGroup[]> {
  const stored: TopicGroup[] = await request(tx.objectStore('topicGroups').getAll(scoped(id)));
  const groups = active ? stored.map(group => ({ ...group, messageIds: group.messageIds.filter(key => active.has(key))
    .sort((a, b) => active.get(a)! - active.get(b)!) })) : stored;
  if (!order?.length) return groups;
  const byId = new Map(groups.map(group => [group.id, group]));
  return displayOrder([...byId.keys()], order).map(topicId => byId.get(topicId)!);
}

export function library(io: Connection) {
  return {
    createTopic: (id: string, topicId: string, title: string, signal?: AbortSignal) => io.write(id, signal, async (tx) => {
      requireInput(validId(topicId) && validId(title), 'Invalid topic.');
      const row = await conversation(tx, id);
      const old = await get<TopicGroup>(tx, 'topicGroups', [id, topicId]);
      if (old) {
        requireInput(old.title === title, 'Topic ID already exists.');
        return outcome(old);
      }
      const topic: TopicGroup = { conversationId: id, id: topicId, title, messageIds: [] };
      const order = await topicOrder(tx, row);
      row.topicOrder = [...order, topicId];
      tx.objectStore('topicGroups').add(topic);
      touch(tx, row);
      return outcome(topic, true);
    }),
    renameTopic: (id: string, topicId: string, title: string, signal?: AbortSignal) => io.write(id, signal, async (tx) => {
      requireInput(validId(topicId) && validId(title), 'Invalid topic.');
      const row = await conversation(tx, id);
      const old = requireFound(await get<TopicGroup>(tx, 'topicGroups', [id, topicId]));
      const trimmed = title.trim();
      if (old.title === trimmed) return outcome(summary(row));
      tx.objectStore('topicGroups').put({ ...old, title: trimmed });
      touch(tx, row);
      return outcome(summary(row), true);
    }),
    reorderTopics: (id: string, topicIds: readonly string[], expectedRevision: number, signal?: AbortSignal) => io.write(id, signal, async (tx) => {
      requireInput(Array.isArray(topicIds) && Number.isSafeInteger(expectedRevision) && expectedRevision >= 0,
        'Invalid topic order or revision.');
      const order = [...topicIds];
      const requested = new Set(order);
      requireInput(requested.size === order.length && order.every(validId), 'Invalid or duplicate topic IDs.');
      const row = await conversation(tx, id);
      if (row.revision !== expectedRevision) throw new DataError('ORDER_CONFLICT', 'The conversation revision has changed.');
      const current = await topicOrder(tx, row);
      requireInput(order.length === current.length && current.every(topicId => requested.has(topicId)),
        'Topic order must contain every topic in this conversation exactly once.');
      if (sameOrder(current, order)) return outcome(summary(row));
      row.topicOrder = order;
      touch(tx, row);
      return outcome(summary(row), true);
    }),
    setMessageTopics: (target: MessageRef, topicIds: readonly string[], signal?: AbortSignal) =>
      io.write(target.conversationId, signal, async (tx) => {
        requireInput(validId(target.messageId), 'Invalid message ID.');
        const key = [target.conversationId, target.messageId];
        requireInput(Array.isArray(topicIds) && topicIds.every(validId), 'Invalid topic IDs.');
        const row = await conversation(tx, target.conversationId);
        if (row.branch) requireFound(row.messageIds.includes(target.messageId) ? target.messageId : undefined);
        requireFound(await request(tx.objectStore('messages').getKey(key)));
        const topics: TopicGroup[] = await request(tx.objectStore('topicGroups').getAll(scoped(target.conversationId)));
        const known = new Set(topics.map((topic) => topic.id));
        for (const id of topicIds) requireFound(known.has(id) ? id : undefined);
        const wanted = new Set(topicIds);
        const order = new Map(row.messageIds.map((id, i) => [id, i]));
        let changed = false;
        for (const topic of topics) {
          const included = topic.messageIds.includes(target.messageId);
          if (included === wanted.has(topic.id)) continue;
          const messageIds = included ? topic.messageIds.filter((id) => id !== target.messageId) :
            [...topic.messageIds, target.messageId].sort((a, b) => (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity));
          tx.objectStore('topicGroups').put({ ...topic, messageIds });
          changed = true;
        }
        if (changed) touch(tx, row);
        return outcome(undefined, changed);
      }),
    listTopics: (id: string, signal?: AbortSignal) => io.read(['conversations', 'topicGroups'], signal, async (tx) => {
      requireInput(validId(id), 'Invalid conversation ID.');
      const row = await get<ConversationRow>(tx, 'conversations', id);
      return readTopics(tx, id, row?.topicOrder, activeOrder(row));
    }),
    deleteTopic: (id: string, topicId: string, signal?: AbortSignal) => io.write(id, signal, async (tx) => {
      requireInput(validId(topicId), 'Invalid topic ID.');
      const row = await conversation(tx, id), key = [id, topicId];
      if (await request(tx.objectStore('topicGroups').getKey(key)) === undefined) return outcome(undefined);
      if (row.topicOrder) row.topicOrder = row.topicOrder.filter(existing => existing !== topicId);
      tx.objectStore('topicGroups').delete(key);
      touch(tx, row);
      return outcome(undefined, true);
    }),
    putTemplate: (id: string, template: PromptTemplate, signal?: AbortSignal) => io.write(id, signal, async (tx) => {
      requireInput(validId(template.id) && validId(template.title) && typeof template.body === 'string' &&
        Number.isSafeInteger(template.createdAt) && Number.isSafeInteger(template.updatedAt) &&
        template.createdAt >= 0 && template.updatedAt >= template.createdAt, 'Invalid prompt template.');
      await conversation(tx, id);
      const old = await get<PromptTemplate>(tx, 'conversationTemplates', [id, template.id]);
      if (old && old.updatedAt >= template.updatedAt) return outcome(old);
      const value = { ...template, createdAt: old?.createdAt ?? template.createdAt, conversationId: id };
      tx.objectStore('conversationTemplates').put(value);
      return outcome(value);
    }),
    listTemplates: (id: string, signal?: AbortSignal) => io.read(['conversationTemplates'], signal, async (tx): Promise<PromptTemplate[]> => {
      requireInput(validId(id), 'Invalid conversation ID.');
      return request(tx.objectStore('conversationTemplates').getAll(scoped(id)));
    }),
    deleteTemplate: (id: string, templateId: string, signal?: AbortSignal) => io.write(id, signal, async (tx) => {
      requireInput(validId(templateId), 'Invalid template ID.');
      await request(tx.objectStore('conversationTemplates').delete([id, templateId]));
      return outcome(undefined);
    }),
    listProfileTemplates: (signal?: AbortSignal) => io.read(['promptTemplates'], signal, async (tx) => {
      const values: (PromptTemplate & { conversationId?: string })[] = await request(tx.objectStore('promptTemplates').getAll());
      return values.filter((value) => value.conversationId === undefined);
    }),
  };
}
