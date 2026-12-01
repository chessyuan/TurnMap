import { expect, it, vi } from 'vitest';
import { mountRail } from '../../src/content/ui/rail';
import type { MessageRepository, NavigationService } from '../../src/shared';

function host() {
  const element = document.createElement('div');
  document.body.append(element);
  return element.attachShadow({ mode: 'open' });
}

it('does not insert UI or subscribe when the conversation already ended', () => {
  const root = host();
  const scope = new AbortController();
  scope.abort();
  const watchIndex = vi.fn<MessageRepository['watchIndex']>();
  const watchReading = vi.fn<NonNullable<NavigationService['watchReading']>>();
  mountRail(root, 'c', { repository: { watchIndex }, navigation: { locate: vi.fn(), watchReading } }, scope.signal);
  expect(root.childElementCount).toBe(0);
  expect(watchIndex).not.toHaveBeenCalled();
  expect(watchReading).not.toHaveBeenCalled();
});

it('reports an index failure without rendering provider message text or leaving UI after abort', async () => {
  const root = host();
  const scope = new AbortController();
  const watchIndex: MessageRepository['watchIndex'] = async function* () {
    yield { ok: false, error: { code: 'STORAGE_FAILED', message: '<private-fixture-text>' } };
  };
  mountRail(root, 'c', { repository: { watchIndex }, navigation: { locate: vi.fn() } }, scope.signal);
  try {
    await vi.waitFor(() => expect(root.querySelector('[role="status"]')?.textContent).toBe('暂时无法读取提问索引'));
    expect(root.textContent).not.toContain('private-fixture-text');
  } finally {
    scope.abort();
  }
  expect(root.childElementCount).toBe(0);
});

it('keeps an assistant-only conversation quiet', async () => {
  const root = host();
  const scope = new AbortController();
  let consumed = false;
  const watchIndex: MessageRepository['watchIndex'] = async function* () {
    yield { ok: true, value: {
      conversationId: 'c', metadata: { conversationId: 'c', title: null, url: 'https://turnmap.example/c' },
      revision: 1, messageCount: 1, historyStartReached: false,
      items: [{ conversationId: 'c', messageId: 'a', role: 'assistant', preview: 'test answer', bookmark: null }],
    } };
    consumed = true;
  };
  mountRail(root, 'c', { repository: { watchIndex }, navigation: { locate: vi.fn() } }, scope.signal);
  try {
    await vi.waitFor(() => expect(consumed).toBe(true));
    expect(root.querySelector('nav')?.hidden).toBe(true);
    expect(root.querySelectorAll('[role="option"]')).toHaveLength(0);
  } finally {
    scope.abort();
  }
});
