import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '../../support/extension';
import { parseHistoryTranscript } from '../../../src/content/adapters/chatgpt/transcript';
import { messagePreview } from '../../../src/shared/indexing/text';
import { branchPage, type Turn } from './branch-page';

test('switches between two recorded sibling prompts in the public India map archive without changing their IDs', async ({ page, context }) => {
  const dir = process.env.TURNMAP_QA_ARCHIVES;
  test.skip(!dir, 'Enable the pinned public archives from docs/TEST_PLAN.md.');
  const graph = JSON.parse(await readFile(join(dir!, 'india-map-with-khargone.json'), 'utf8'));
  const activeTip = 'ad3e264f-fb8d-4e3d-9390-cd8b521dbdb8', siblingTip = 'f818416f-21b4-4be0-ab6e-855e556d2184';
  const activeQuestion = 'aaa21ebb-4ef9-469c-a75e-e467b6d51ae1', siblingQuestion = 'aaa2a8da-7ff9-4f9b-994c-91e0183a4920';
  expect(graph.mapping[activeQuestion].parent).toBe(graph.mapping[siblingQuestion].parent);
  function path(tip: string) {
    const transcript = parseHistoryTranscript({ ...graph, current_node: tip }, 'archive');
    if (!transcript.ok) throw new Error(transcript.error.code);
    const turns: Turn[] = [];
    for (const m of transcript.value.messages) {
      if (m.role === 'user') turns.push({ key: m.messageId, question: m.text, answer: '' });
      else {
        const turn = turns.at(-1)!;
        expect(turn.answer).toBe('');
        Object.assign(turn, { answer: m.text, answerKey: m.messageId });
      }
    }
    return turns;
  }
  const active = path(activeTip), sibling = path(siblingTip);
  expect(active.at(-1)!.key).toBe(activeQuestion);
  expect(sibling.at(-1)!.key).toBe(siblingQuestion);
  const chat = await branchPage(page, active, 0, true, (id, turns) => ({ ...graph, id, conversation_id: id,
    current_node: turns.at(-1)!.key === activeQuestion ? activeTip : siblingTip }));
  const worker = context.serviceWorkers().find(w => w.url().endsWith('/background.js'))!;
  async function check(turns: Turn[]) {
    await expect(chat.rail.getByRole('option').last()).toHaveAccessibleName('提问 ' + turns.length + '，' + messagePreview(turns.at(-1)!.question));
    const ids = turns.flatMap(t => t.answerKey ? [t.key, t.answerKey] : [t.key]);
    await expect.poll(() => worker.evaluate(async id => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open('turnmap'); open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error);
      });
      try {
        return await new Promise<string[] | undefined>((resolve, reject) => {
          const get = db.transaction('conversations').objectStore('conversations').get(id);
          get.onsuccess = () => resolve(get.result?.messageIds); get.onerror = () => reject(get.error);
        });
      } finally { db.close(); }
    }, chat.id)).toEqual(ids);
  }
  await check(active);
  for (let i = 0; i < 2; i++) {
    chat.server(sibling);
    await chat.version(activeQuestion, 'Previous', sibling);
    await check(sibling);
    chat.server(active);
    await chat.version(siblingQuestion, 'Next', active);
    await check(active);
  }
});
