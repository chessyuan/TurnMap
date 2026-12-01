import { createDataService, openDatabase } from 'turnmap-qa-data';
import { mountPanel } from '../../src/content/ui/panel';

const id = 'indexed-drawer';
let close;

function unwrap(result) {
  if (!result.ok) throw new Error(result.error.code + ' ' + result.error.message);
  return result.value;
}

export async function mount(databaseName, seed) {
  const db = unwrap(await openDatabase({ open: (_, version) => indexedDB.open(databaseName, version) }));
  const data = createDataService(db);
  const life = new AbortController();
  close = () => { life.abort(); data.close(); };
  if (seed) {
    unwrap(await data.applySnapshot({
      metadata: { conversationId: id, title: '集成测试', url: 'https://chatgpt.com/c/' + id },
      observedAt: 100, placement: { kind: 'overlap' }, historyStartReached: true,
      messages: [
        { conversationId: id, messageId: 'q', role: 'user', text: '发布前检查什么？', state: 'final' },
        { conversationId: id, messageId: 'a', role: 'assistant', text: '检查回滚开关和审计记录。', state: 'final' },
      ],
    }));
    unwrap(await data.recoverIndexes());
  }
  const host = document.querySelector('#qa-host');
  mountPanel(host.shadowRoot ?? host.attachShadow({ mode: 'open' }), id, {
    repository: data, search: data,
    navigation: {
      async locate() { return { ok: false, error: { code: 'NOT_RENDERED', message: '测试页未挂载聊天消息。' } }; },
      async *backfill() { throw new Error('Unexpected history request'); },
    },
  }, life.signal);
}

export function unmount() { close?.(); }
