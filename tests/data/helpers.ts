import { IDBFactory, IDBKeyRange as FakeRange } from 'fake-indexeddb';
import { afterEach, vi } from 'vitest';
import type { ConversationMessage, ConversationSnapshot, Result } from '../../src/shared';
import { createDataService, openDatabase } from '../../src/background/database';
import { buildDocument } from '../../src/shared/indexing/document';

const cleanups = new Set<() => void>();
afterEach(() => { for (const close of cleanups) close(); cleanups.clear(); vi.unstubAllGlobals(); });

export function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error.code + ' ' + result.error.message);
  return result.value;
}

export async function setup(factory = new IDBFactory(), analyzer = buildDocument) {
  vi.stubGlobal('IDBKeyRange', FakeRange);
  const db = value(await openDatabase(factory));
  const service = createDataService(db, analyzer);
  cleanups.add(service.close);
  return { db, factory, service };
}

export function message(id: string, key: string, text: string, role: ConversationMessage['role'] = 'user'): ConversationMessage {
  return { conversationId: id, messageId: key, text, role, state: 'final' };
}

export function snapshot(id: string, messages: readonly ConversationMessage[], observedAt = 1,
  changes: Partial<ConversationSnapshot> = {}): ConversationSnapshot {
  return { metadata: { conversationId: id, title: id, url: 'https://chatgpt.com/c/' + id }, messages,
    observedAt, placement: { kind: 'overlap' }, historyStartReached: false, ...changes };
}
