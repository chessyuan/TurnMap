import { openDatabase } from '../data/database';
import type { Result } from '../shared';
import { OPEN_DATABASE } from './protocol';

async function databaseVersion(): Promise<Result<number>> {
  const result = await openDatabase();
  if (!result.ok) return result;
  const version = result.value.version;
  result.value.close();
  return { ok: true, value: version };
}

chrome.runtime.onMessage.addListener((request: unknown, sender, respond) => {
  if (request !== OPEN_DATABASE || sender.id !== chrome.runtime.id) return;
  void databaseVersion().then(respond);
  return true;
});
