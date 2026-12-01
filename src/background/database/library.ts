import type { Bookmark, MessageRef, PromptTemplate, TopicGroup } from '../../shared';
import { Connection, conversation, outcome, touch } from './connection';
import type { TaggedBookmark } from './records';
import { get, request, requireFound, requireInput, scoped, validId } from './transaction';

const same = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length && left.every((id, index) => id === right[index]);

function refKey(target: MessageRef) {
  requireInput(validId(target.conversationId) && validId(target.messageId), 'Invalid bookmark target.');
  return [target.conversationId, target.messageId];
}

export function bookmarkView(mark: Bookmark): Bookmark {
  const { conversationId, messageId, note, createdAt, updatedAt } = mark;
  return { conversationId, messageId, note, createdAt, updatedAt };
}

export function library(io: Connection) {
  const editBookmark = (target: MessageRef, change: { note: string } | { tags: readonly string[] },
    create: boolean, signal?: AbortSignal) => io.write(target.conversationId, signal, async (tx) => {
    const key = refKey(target), row = await conversation(tx, target.conversationId);
    requireFound(await request(tx.objectStore('messages').getKey(key)));
    const old = await get<TaggedBookmark>(tx, 'bookmarks', key);
    if (!create) requireFound(old);
    const note = 'note' in change ? change.note : old!.note;
    requireInput(typeof note === 'string', 'Invalid bookmark note.');
    const inputTags = 'tags' in change ? change.tags : old?.tags ?? [];
    requireInput(Array.isArray(inputTags) && inputTags.every(validId), 'Invalid bookmark tags.');
    const tags = [...new Set(inputTags.map((tag) => tag.trim()))].sort();
    if (old && old.note === note && same(old.tags ?? [], tags)) return outcome({ ...old, tags });
    const now = Math.max(Date.now(), old?.updatedAt ?? 0);
    const value: TaggedBookmark = { conversationId: target.conversationId, messageId: target.messageId,
      note, tags, createdAt: old?.createdAt ?? now, updatedAt: now };
    tx.objectStore('bookmarks').put(value);
    touch(tx, row);
    return outcome(value, true);
  });

  const changeTag = (id: string, from: string, to: string | null, signal?: AbortSignal) => io.write(id, signal, async (tx) => {
    requireInput(validId(from) && (to === null || validId(to)), 'Invalid tag.');
    const row = await conversation(tx, id);
    const source = from.trim(), destination = to?.trim();
    if (source === destination) return outcome(0);
    const store = tx.objectStore('bookmarks');
    const marks: TaggedBookmark[] = await request(store.getAll(scoped(id)));
    let changed = 0;
    for (const mark of marks) {
      if (!mark.tags?.includes(source)) continue;
      const tags = new Set(mark.tags);
      tags.delete(source);
      if (destination) tags.add(destination);
      store.put({ ...mark, tags: [...tags].sort(), updatedAt: Math.max(Date.now(), mark.updatedAt) });
      changed++;
    }
    if (changed) touch(tx, row);
    return outcome(changed, changed > 0);
  });

  return {
    listTags: (id: string, signal?: AbortSignal) => io.read(['bookmarks'], signal, async (tx) => {
      requireInput(validId(id), 'Invalid conversation ID.');
      const marks: TaggedBookmark[] = await request(tx.objectStore('bookmarks').getAll(scoped(id)));
      const counts = new Map<string, number>();
      for (const mark of marks) for (const tag of mark.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1);
      return [...counts.keys()].sort().map((tag) => ({ tag, bookmarkCount: counts.get(tag)! }));
    }),
    renameTag: (id: string, from: string, to: string, signal?: AbortSignal) => changeTag(id, from, to, signal),
    removeTag: (id: string, tag: string, signal?: AbortSignal) => changeTag(id, tag, null, signal),
    putBookmark: (target: MessageRef, note: string, signal?: AbortSignal) => editBookmark(target, { note }, true, signal),
    updateBookmarkNote: (target: MessageRef, note: string, signal?: AbortSignal) => editBookmark(target, { note }, false, signal),
    setBookmarkTags: (target: MessageRef, tags: readonly string[], signal?: AbortSignal) => editBookmark(target, { tags }, false, signal),
    listBookmarks: (id: string, signal?: AbortSignal) => io.read(['bookmarks'], signal, async (tx) => {
      requireInput(validId(id), 'Invalid conversation ID.');
      const marks: TaggedBookmark[] = await request(tx.objectStore('bookmarks').getAll(scoped(id)));
      return marks.map((mark) => ({ ...mark, tags: mark.tags ?? [] }));
    }),
    removeBookmark: (target: MessageRef, signal?: AbortSignal) => io.write(target.conversationId, signal, async (tx) => {
      const key = refKey(target), store = tx.objectStore('bookmarks');
      if (await request(store.getKey(key)) === undefined) return outcome(undefined);
      const row = await conversation(tx, target.conversationId);
      store.delete(key);
      touch(tx, row);
      return outcome(undefined, true);
    }),
    createTopic: (id: string, topicId: string, title: string, signal?: AbortSignal) => io.write(id, signal, async (tx) => {
      requireInput(validId(topicId) && validId(title), 'Invalid topic.');
      const row = await conversation(tx, id);
      const old = await get<TopicGroup>(tx, 'topicGroups', [id, topicId]);
      if (old) {
        requireInput(old.title === title, 'Topic ID already exists.');
        return outcome(old);
      }
      const topic: TopicGroup = { conversationId: id, id: topicId, title, messageIds: [] };
      tx.objectStore('topicGroups').add(topic);
      touch(tx, row);
      return outcome(topic, true);
    }),
    renameTopic: (id: string, topicId: string, title: string, signal?: AbortSignal) => io.write(id, signal, async (tx) => {
      requireInput(validId(topicId) && validId(title), 'Invalid topic.');
      const row = await conversation(tx, id);
      const old = requireFound(await get<TopicGroup>(tx, 'topicGroups', [id, topicId]));
      if (old.title === title) return outcome(old);
      const updated = { ...old, title };
      tx.objectStore('topicGroups').put(updated);
      touch(tx, row);
      return outcome(updated, true);
    }),
    setMessageTopics: (target: MessageRef, topicIds: readonly string[], signal?: AbortSignal) =>
      io.write(target.conversationId, signal, async (tx) => {
        const key = refKey(target);
        requireInput(Array.isArray(topicIds) && topicIds.every(validId), 'Invalid topic IDs.');
        const row = await conversation(tx, target.conversationId);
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
            [...topic.messageIds, target.messageId].sort((a, b) => order.get(a)! - order.get(b)!);
          tx.objectStore('topicGroups').put({ ...topic, messageIds });
          changed = true;
        }
        if (changed) touch(tx, row);
        return outcome(undefined, changed);
      }),
    listTopics: (id: string, signal?: AbortSignal) => io.read(['topicGroups'], signal, async (tx): Promise<TopicGroup[]> => {
      requireInput(validId(id), 'Invalid conversation ID.');
      return request(tx.objectStore('topicGroups').getAll(scoped(id)));
    }),
    deleteTopic: (id: string, topicId: string, signal?: AbortSignal) => io.write(id, signal, async (tx) => {
      requireInput(validId(topicId), 'Invalid topic ID.');
      const row = await conversation(tx, id), key = [id, topicId];
      if (await request(tx.objectStore('topicGroups').getKey(key)) === undefined) return outcome(undefined);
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
