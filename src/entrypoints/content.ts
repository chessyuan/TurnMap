import type { Result } from '../shared';
import { ensureHost } from '../ui/host';
import { OPEN_DATABASE } from './protocol';

async function start(): Promise<void> {
  const response = await chrome.runtime.sendMessage<typeof OPEN_DATABASE, Result<number>>(OPEN_DATABASE);
  if (response.ok) {
    ensureHost(document);
  } else {
    console.warn('TurnMap storage initialization failed', response.error.code);
  }
}

void start().catch(() => console.warn('TurnMap service worker unavailable'));
