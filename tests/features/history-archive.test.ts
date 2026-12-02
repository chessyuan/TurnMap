import { expect, it } from 'vitest';
import { createFileHistory } from '../../src/options/history-archive';

function chat(id: string, title: string, updated: number) {
  return { id, title, update_time: updated, current_node: 'a', mapping: {
    root: { id: 'root', parent: null, children: ['q'], message: null },
    q: { id: 'q', parent: 'root', children: ['a'], message: { id: 'q', author: { role: 'user' },
      recipient: 'all', content: { content_type: 'text', parts: ['问'] } } },
    a: { id: 'a', parent: 'q', children: [], message: { id: 'a', author: { role: 'assistant' },
      recipient: 'all', content: { content_type: 'text', parts: ['答'] } } },
  } };
}
const file = (value: string) => new File([value], 'conversations-001.json');
const live = () => new AbortController().signal;

it('indexes file-backed records across UTF-8 chunks, escapes and numbered shards', async () => {
  const archive = createFileHistory();
  const long = '多字节【🎯】'.repeat(10000) + ' } ] "';
  const newer = chat('chosen', long, 2);
  const older = chat('chosen', 'old', 1);
  expect(await archive.load([file('\uFEFF ' + JSON.stringify([newer, chat('other', '另一段', 1)])),
    file(JSON.stringify(older))], live())).toEqual({ ok: true, value: 2 });
  expect(archive.list().map(row => row.title)).toEqual([long, '另一段']);
  const selected = await archive.read('chosen', live());
  expect(selected.ok && selected.value.messages.map(row => row.text)).toEqual(['问', '答']);
});

it('commits no partial catalog from malformed or cancelled file selections', async () => {
  const archive = createFileHistory();
  const one = JSON.stringify(chat('keep', '原始', 1));
  await archive.load([file(one)], live());
  const candidate = JSON.stringify(chat('new', '新', 1));
  for (const broken of ['[' + candidate, '[' + candidate + ',]', candidate + ' garbage']) {
    expect(await archive.load([file(candidate), file(broken)], live())).toMatchObject({ ok: false });
    expect(archive.list().map(row => row.conversationId)).toEqual(['keep']);
  }
  const abort = new AbortController(); abort.abort();
  expect(await archive.read('keep', abort.signal)).toMatchObject({ ok: false, error: { code: 'ABORTED' } });
});
