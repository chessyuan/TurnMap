import { seedLegacyV2 } from './legacy-v2';

/** Reproduce the previous schema with indexed data, annotations and a personal prompt. */
export async function seedLegacyV3(factory: Pick<IDBFactory, 'open'>, name: string) {
  await seedLegacyV2(factory, name);
  return new Promise<void>((resolve, reject) => {
    const opening = factory.open(name, 3);
    opening.onupgradeneeded = () => {
      const target = { conversationId: 'legacy', messageId: 'reply' };
      const headings = opening.result.createObjectStore('headingBookmarks', { keyPath: ['conversationId', 'messageId', 'headingId'] });
      headings.put({ ...target, headingId: 'first', tags: ['important'], note: 'heading memo', createdAt: 5, updatedAt: 6 });
      const tx = opening.transaction!;
      const messages = tx.objectStore('messages');
      const prior = messages.get(['legacy', 'reply']);
      prior.onsuccess = () => messages.put({ ...prior.result, headings: [{ id: 'first', level: 2, text: 'Summary' }] });
      tx.objectStore('promptTemplates').put({ id: 'personal', title: 'Saved before v4', body: 'Old body', createdAt: 3, updatedAt: 5 });
      tx.objectStore('conversationTemplates').put({ conversationId: 'legacy', id: 'personal', title: 'Conversation template',
        body: 'Scoped body', createdAt: 1, updatedAt: 2 });
    };
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => { opening.result.close(); resolve(); };
  });
}
