// Frozen b197757 disk layout. The fixture also runs in the extension worker.
export function seedLegacyV2(factory: Pick<IDBFactory, 'open'>, name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const opening = factory.open(name, 2);
    opening.onupgradeneeded = () => {
      const db = opening.result;
      const messageKey = ['conversationId', 'messageId'];
      const conversations = db.createObjectStore('conversations', { keyPath: 'conversationId' });
      conversations.createIndex('byTitle', 'titleKeys', { multiEntry: true });
      const messages = db.createObjectStore('messages', { keyPath: messageKey });
      messages.createIndex('byState', ['conversationId', 'indexState']);
      const marks = db.createObjectStore('bookmarks', { keyPath: messageKey });
      const topics = db.createObjectStore('topicGroups', { keyPath: ['conversationId', 'id'] });
      db.createObjectStore('promptTemplates', { keyPath: 'id' });
      const counts = db.createObjectStore('indexMetadata', { keyPath: 'conversationId' });
      db.createObjectStore('observations', { keyPath: messageKey });
      db.createObjectStore('tombstones', { keyPath: messageKey });
      db.createObjectStore('conversationTemplates', { keyPath: ['conversationId', 'id'] });
      const documents = db.createObjectStore('searchDocuments', { keyPath: messageKey });
      documents.createIndex('byTerm', 'keys', { multiEntry: true });
      documents.createIndex('byRole', ['conversationId', 'role']);

      const conversationId = 'legacy', messageId = 'reply';
      const target = { conversationId, messageId };
      conversations.add({ conversationId, title: null, url: 'https://chatgpt.com/c/legacy', messageIds: [messageId],
        historyStartReached: true, epoch: 'v2-epoch', revision: 9, titleObservedAt: -1, urlObservedAt: 1, titleKeys: [] });
      messages.add({ ...target, text: 'old', role: 'assistant', state: 'final', observedAt: 1, indexState: 'indexed',
        indexFields: { heading: [], code: [] } });
      documents.add({ ...target, role: 'assistant', keys: ['bold', 'bld', 'bd'].map(key => [conversationId, key]) });
      counts.add({ conversationId, pending: 0, failed: 0, indexed: 1 });
      marks.add({ ...target, note: 'v2 memo', tags: ['v2'], createdAt: 4, updatedAt: 7 });
      topics.add({ conversationId, id: 'z', title: 'Z', messageIds: [messageId] });
      topics.add({ conversationId, id: 'a', title: 'A', messageIds: [] });
    };
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => { opening.result.close(); resolve(); };
  });
}
