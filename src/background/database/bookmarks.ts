import type { Bookmark, BookmarkUpdate, MessageRef } from '../../shared';
import { Connection, conversation, outcome, touch } from './connection';
import { activeOrder, sameOrder, type ConversationRow, type StoredMessage, type TaggedBookmark } from './records';
import { get, request, requireFound, requireInput, scoped, validId } from './transaction';

export const bookmarkStores = ['bookmarks', 'headingBookmarks'];

function bookmarkAddress(tx: IDBTransaction, target: MessageRef) {
  const { conversationId, messageId, headingId } = target;
  requireInput(validId(conversationId) && validId(messageId) && (headingId === undefined || validId(headingId)),
    'Invalid bookmark target.');
  return headingId === undefined
    ? { store: tx.objectStore('bookmarks'), key: [conversationId, messageId] }
    : { store: tx.objectStore('headingBookmarks'), key: [conversationId, messageId, headingId] };
}

function bookmarkView(mark: Bookmark, headingId?: string): TaggedBookmark {
  const { conversationId, messageId, note, createdAt, updatedAt, tags = [] } = mark;
  return { conversationId, messageId, ...(headingId === undefined ? {} : { headingId }), note, tags, createdAt, updatedAt };
}

export async function readBookmarks(tx: IDBTransaction, id: string, active?: ReadonlyMap<string, number>): Promise<TaggedBookmark[]> {
  const range = scoped(id);
  const [messages, headings]: [Bookmark[], Bookmark[]] = await Promise.all([
    request(tx.objectStore('bookmarks').getAll(range)), request(tx.objectStore('headingBookmarks').getAll(range)),
  ]);
  const marks = [...messages.map(mark => bookmarkView(mark)), ...headings.map(mark => bookmarkView(mark, mark.headingId))];
  return active ? marks.filter(mark => active.has(mark.messageId)) : marks;
}

function normalizeTags(input: readonly string[] | undefined, legacySort: boolean) {
  requireInput(Array.isArray(input), 'Invalid bookmark tags.');
  const tags = new Set<string>();
  for (const tag of input) {
    requireInput(typeof tag === 'string' && (!legacySort || validId(tag)), 'Invalid bookmark tag.');
    const trimmed = tag.trim();
    if (trimmed) tags.add(trimmed);
  }
  return legacySort ? [...tags].sort() : [...tags];
}

export function bookmarks(io: Connection) {
  const edit = (target: MessageRef, update: BookmarkUpdate, signal?: AbortSignal,
    options: { existing?: boolean; legacySort?: boolean } = {}) => io.write(target.conversationId, signal, async (tx) => {
    requireInput(update && typeof update === 'object' && ('note' in update || 'tags' in update), 'Empty bookmark update.');
    const requestedNote = update.note;
    requireInput(!('note' in update) || typeof requestedNote === 'string', 'Invalid bookmark note.');
    const requestedTags = 'tags' in update ? normalizeTags(update.tags, options.legacySort === true) : undefined;
    const { conversationId, messageId, headingId } = target;
    const { store, key } = bookmarkAddress(tx, target);
    const row = await conversation(tx, conversationId);
    if (row.branch) requireFound(row.messageIds.includes(messageId) ? messageId : undefined);
    const record: Bookmark | undefined = await request(store.get(key));
    const old = record && bookmarkView(record, headingId);
    if (options.existing) requireFound(old);
    const messageKey = [conversationId, messageId];
    if (!old && headingId !== undefined) {
      const message = requireFound(await get<StoredMessage>(tx, 'messages', messageKey));
      requireFound(message.headings?.find(heading => heading.id === headingId));
    } else if (!old) {
      requireFound(await request(tx.objectStore('messages').getKey(messageKey)));
    }
    const note = requestedNote ?? old?.note ?? '';
    const tags = requestedTags ?? old?.tags ?? [];
    if (old && old.note === note && sameOrder(old.tags, tags)) return outcome(old);
    const now = Math.max(Date.now(), old?.updatedAt ?? 0);
    const mark: TaggedBookmark = { conversationId, messageId, ...(headingId === undefined ? {} : { headingId }), note, tags,
      createdAt: old?.createdAt ?? now, updatedAt: now };
    store.put(mark);
    touch(tx, row);
    return outcome(mark, true);
  });

  const changeTag = (id: string, from: string, to: string | null, signal?: AbortSignal) => io.write(id, signal, async (tx) => {
    requireInput(validId(from) && (to === null || validId(to)), 'Invalid tag.');
    const row = await conversation(tx, id);
    const source = from.trim(), destination = to?.trim();
    if (source === destination) return outcome(0);
    let changed = 0;
    for (const mark of await readBookmarks(tx, id, activeOrder(row))) {
      if (!mark.tags.includes(source)) continue;
      const tags = new Set(mark.tags);
      tags.delete(source);
      if (destination) tags.add(destination);
      bookmarkAddress(tx, mark).store.put({ ...mark, tags: [...tags].sort(), updatedAt: Math.max(Date.now(), mark.updatedAt) });
      changed++;
    }
    if (changed) touch(tx, row);
    return outcome(changed, changed > 0);
  });

  return {
    putBookmarkDetails: (target: MessageRef, update: BookmarkUpdate, signal?: AbortSignal) => edit(target, update, signal),
    putBookmark: (target: MessageRef, note: string, signal?: AbortSignal) => edit(target, { note }, signal),
    updateBookmarkNote: (target: MessageRef, note: string, signal?: AbortSignal) => edit(target, { note }, signal, { existing: true }),
    setBookmarkTags: (target: MessageRef, tags: readonly string[], signal?: AbortSignal) =>
      edit(target, { tags }, signal, { existing: true, legacySort: true }),
    listBookmarks: (id: string, signal?: AbortSignal) => io.read(['conversations', ...bookmarkStores], signal, async (tx) => {
      requireInput(validId(id), 'Invalid conversation ID.');
      return readBookmarks(tx, id, activeOrder(await get<ConversationRow>(tx, 'conversations', id)));
    }),
    removeBookmark: (target: MessageRef, signal?: AbortSignal) => io.write(target.conversationId, signal, async (tx) => {
      const id = target.conversationId;
      const { store, key } = bookmarkAddress(tx, target);
      if (await request(store.getKey(key)) === undefined) return outcome(undefined);
      const row = await conversation(tx, id);
      store.delete(key);
      touch(tx, row);
      return outcome(undefined, true);
    }),
    listTags: (id: string, signal?: AbortSignal) => io.read(['conversations', ...bookmarkStores], signal, async (tx) => {
      requireInput(validId(id), 'Invalid conversation ID.');
      const counts = new Map<string, number>();
      for (const mark of await readBookmarks(tx, id, activeOrder(await get<ConversationRow>(tx, 'conversations', id)))) {
        for (const tag of mark.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
      return [...counts.keys()].sort().map(tag => ({ tag, bookmarkCount: counts.get(tag)! }));
    }),
    renameTag: (id: string, from: string, to: string, signal?: AbortSignal) => changeTag(id, from, to, signal),
    removeTag: (id: string, tag: string, signal?: AbortSignal) => changeTag(id, tag, null, signal),
  };
}
