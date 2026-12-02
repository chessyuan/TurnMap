import { expect, it } from 'vitest';
import { BlobReader, BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js/lib/zip-core-native.js';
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

async function zip(name: string, files: Record<string, Blob | string>): Promise<File> {
  const writer = new ZipWriter(new BlobWriter('application/zip'), { useWebWorkers: false });
  for (const [path, value] of Object.entries(files)) {
    await writer.add(path, typeof value === 'string' ? new TextReader(value) : new BlobReader(value));
  }
  return new File([await writer.close()], name, { type: 'application/zip' });
}

it('reads flat and nested official ZIP shards while ignoring archives and JSON unrelated to conversations', async () => {
  const archive = createFileHistory();
  const shard = await zip('part.zip', { 'ChatGPT/conversations-001.json': JSON.stringify([chat('inner', '来自分卷', 3)]) });
  const official = await zip('OpenAI-export.zip', {
    'personal/conversations.json': JSON.stringify([chat('outer', '来自外层', 1)]),
    'ChatGPT/Conversations__part-001.zip': shard,
    'Files__files-001.zip': 'not a conversation archive',
    'personal/account.json': '{',
  });
  expect(await archive.load([official], live())).toEqual({ ok: true, value: 2 });
  expect(new Set(archive.list().map(row => row.conversationId))).toEqual(new Set(['inner', 'outer']));
  const selected = await archive.read('inner', live());
  expect(selected.ok && selected.value.messages.map(row => row.text)).toEqual(['问', '答']);
});

it('explains an archive without conversation records and retains the previous file selection', async () => {
  const archive = createFileHistory();
  await archive.load([file(JSON.stringify(chat('keep', '保留', 1)))], live());
  const other = await zip('unrelated.zip', { 'user.json': '{}', 'chat.html': '<html></html>' });
  expect(await archive.load([other], live())).toMatchObject({ ok: false, error: { message: expect.stringContaining('conversations') } });
  expect(archive.list().map(item => item.conversationId)).toEqual(['keep']);
});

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
