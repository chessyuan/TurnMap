import { expect, it, vi } from 'vitest';
import * as extraction from '../../src/content/extraction/text';
import { extractMarkdownHeadings } from '../../src/content/extraction/headings';
import { createChatGPTAdapter } from '../../src/content/adapters/chatgpt';
import { controller, ids, observe, thread, turn, value } from './fixture';

it('recognizes a canonical conversation, project route, home and unsupported origins', async () => {
  const adapter = createChatGPTAdapter(document);
  history.replaceState({}, '', '/g/g-project/c/chat-123?x=1#latest');
  expect(value(await adapter.currentConversation())).toEqual({
    conversationId: 'chat-123', url: 'https://chatgpt.com/g/g-project/c/chat-123', title: 'Conversation',
  });
  history.replaceState({}, '', '/');
  expect(value(await adapter.currentConversation())).toBeNull();
  const other = document.implementation.createHTMLDocument();
  expect(await createChatGPTAdapter(other).currentConversation()).toMatchObject({ ok: false, error: { code: 'UNSUPPORTED_PAGE' } });
  const ctrl = controller(); ctrl.abort();
  expect(await adapter.currentConversation(ctrl.signal)).toMatchObject({ error: { code: 'ABORTED' } });
});

it('extracts role nodes, turn wrappers and single public search IDs, preserving displayed structure', async () => {
  thread().innerHTML = [
    '<article data-testid="conversation-turn-3"><div data-message-author-role="user" data-message-id="u"><div class="whitespace-pre-wrap">line 1\n  line 2</div><button data-testid="file-attachment"><span data-testid="file-name">notes.pdf</span></button></div></article>',
    '<section data-turn="assistant" data-message-id="a"><div class="markdown"><h1>Main</h1><h3>Sub <em>section</em></h3><p>Text <strong>here</strong></p><pre><button>Copy</button><code class="language-js">  x();\n    y();</code></pre><img alt="diagram"></div></section>',
    '<div data-chatgpt-search-unit-key="s:user" data-chatgpt-search-message-ids="s"><p class="whitespace-pre-wrap">marker text</p></div>',
  ].join('');
  const snapshot = await observe().next();
  expect(ids(snapshot)).toEqual(['u', 'a', 's']);
  expect(snapshot.messages.map((m) => m.role)).toEqual(['user','assistant','user']);
  expect(snapshot.messages[0]?.text).toBe('line 1\n  line 2\n[附件：notes.pdf]');
  expect(snapshot.messages[1]?.text).toBe('# Main\n### Sub section\nText here\n```js\n  x();\n    y();\n```\n[图片：diagram]');
  expect(snapshot.messages[2]?.text).toBe('marker text');
});

it('prunes private, system, CSS-hidden, collapsed and draft content before reading text nodes', async () => {
  document.head.insertAdjacentHTML('beforeend', '<style>.masked { display:none }</style>');
  thread().innerHTML = [
    '<article data-message-author-role="system" data-message-id="system"><p class="secret">system instruction</p></article>',
    '<article data-message-author-role="tool" data-message-id="tool"><p class="secret">tool output</p></article>',
    '<article data-message-author-role="assistant" data-message-id="analysis" data-message-channel="analysis"><p class="secret">trace</p></article>',
    '<article data-message-author-role="assistant" data-message-id="ok"><div class="markdown"><p>public</p>',
    '<div aria-hidden="true"><span class="secret">aria</span></div><div inert class="secret">inert</div>',
    '<div hidden class="secret">hidden</div><div class="masked secret">css</div>',
    '<details><summary>Summary</summary><span class="secret">closed</span></details>',
    '<div data-testid="reasoning-block" class="secret">reasoning</div><span contenteditable="true" class="secret">draft</span>',
    '<button class="secret">Copy</button></div></article>',
  ].join('');
  const forbidden = vi.fn(() => { throw new Error('private text was accessed'); });
  for (const el of thread().querySelectorAll('.secret')) {
    Object.defineProperty(el.firstChild!, 'nodeValue', { configurable: true, get: forbidden });
  }
  const snapshot = await observe().next();
  expect(ids(snapshot)).toEqual(['ok']);
  expect(snapshot.messages[0]?.text).toBe('public\nSummary');
  expect(forbidden).not.toHaveBeenCalled();
});

it('reads directly marked public paragraphs and rejects ambiguous multi-message markers', async () => {
  thread().innerHTML = '<section data-turn="assistant" data-message-id="direct"><p>Public paragraph</p></section>'
    + '<section data-turn="user" data-chatgpt-search-message-ids="x y"><p>ambiguous</p></section>';
  const snapshot = await observe().next();
  expect(ids(snapshot)).toEqual(['direct']);
  expect(snapshot.messages[0]?.text).toBe('Public paragraph');
});

it('indexes both sides of modern timeline turns with duplicate IDs on the rendered answer unit', async () => {
  thread().innerHTML = Array.from({ length: 6 }, (_, i) => [
    '<div data-turn-key="q' + i + '"><div data-chatgpt-search-unit-key="turn:0:user" data-chatgpt-search-message-ids="q' + i + '">',
    '<div data-content-search-unit-key="turn:0:user"><div data-user-message-bubble="true">',
    '<div class="whitespace-pre-wrap">Question ' + i + '</div></div></div></div>',
    '<div data-content-search-unit-key="turn:1:assistant" data-chatgpt-search-unit-key="turn:1:assistant"',
    ' data-chatgpt-search-message-ids="a' + i + ' a' + i + '"><div data-message-author-role="tool" data-message-id="private-' + i + '">tool</div>',
    '<h4 class="sr-only">ChatGPT said</h4><div data-response-body><div><h2>Answer ' + i + '</h2><p>Details</p></div></div>',
    '<button>Copy</button></div></div>',
  ].join('')).join('');
  const snapshot = await observe().next();
  expect(ids(snapshot)).toEqual(Array.from({ length: 6 }, (_, i) => ['q' + i, 'a' + i]).flat());
  expect(snapshot.messages.filter(m => m.role === 'assistant').map(m => m.text))
    .toEqual(Array.from({ length: 6 }, (_, i) => '## Answer ' + i + '\nDetails'));
});

it('waits for a site message ID and distinguishes equal text with different IDs', async () => {
  const missing = turn('', 'same');
  missing.dataset.testid = 'conversation-turn-1';
  thread().append(missing, turn('b', 'same'), turn('b', 'same'));
  const stream = observe();
  expect(ids(await stream.next())).toEqual(['b']);
  missing.firstElementChild!.setAttribute('data-message-id', 'a');
  expect(ids(await stream.next())).toEqual(['a', 'b']);
});

it('recognizes question and answer bodies when modern timeline attributes arrive after hydration', async () => {
  thread().innerHTML = '<div data-chatgpt-search-unit-key="t:user" data-chatgpt-search-message-ids="q"><div><div>Prompt</div></div></div>' +
    '<div data-content-search-unit-key="t:assistant" data-chatgpt-search-message-ids="a a"><div><div>Answer</div></div></div>';
  const stream = observe();
  expect(ids(await stream.next())).toEqual([]);
  thread().querySelector('[data-chatgpt-search-unit-key] > div')!.setAttribute('data-user-message-bubble', 'true');
  expect(ids(await stream.next())).toEqual(['q']);
  thread().querySelector('[data-content-search-unit-key] > div')!.setAttribute('data-response-body', '');
  expect(ids(await stream.next())).toEqual(['q', 'a']);
});

it('extracts heading levels and UTF-16 positions while ignoring fenced code', () => {
  const text = '😀 intro\n# First ##\n````js\n## fake\n```\n## still code\n````\n标题\r\n---\r\n###### Last';
  expect(extractMarkdownHeadings(text)).toEqual([
    { level: 1, title: 'First', offset: text.indexOf('# First') },
    { level: 2, title: '标题', offset: text.indexOf('标题') },
    { level: 6, title: 'Last', offset: text.indexOf('######') },
  ]);
});

it('retains streaming edits under one ID and never indexes an edit form draft', async () => {
  const row = turn('a', 'par', 'assistant');
  const body = row.firstElementChild!;
  body.setAttribute('data-is-streaming', 'true');
  thread().append(row);
  const stream = observe();
  expect((await stream.next()).messages[0]).toMatchObject({ text: 'par', state: 'streaming' });
  body.innerHTML = '<p>final</p><form><textarea>private draft</textarea></form>';
  body.setAttribute('data-is-streaming', 'false');
  expect((await stream.next()).messages[0]).toMatchObject({ messageId: 'a', text: 'final', state: 'final' });
  const rerendered = turn('a', 'edited', 'assistant');
  row.replaceWith(rerendered);
  expect((await stream.next()).messages[0]).toMatchObject({ messageId: 'a', text: 'edited' });
});

it('extracts 500 turns and rereads only the edited body', async () => {
  const read = vi.spyOn(extraction, 'messageText');
  const rows = Array.from({ length: 500 }, (_, i) => turn('id-' + i, 'text ' + i, i % 2 ? 'assistant' : 'user'));
  thread().append(...rows);
  const stream = observe();
  const snapshot = await stream.next();
  expect(ids(snapshot)).toEqual(rows.map((_, i) => 'id-' + i));
  expect(read).toHaveBeenCalledTimes(500);
  read.mockClear();
  rows[230]!.firstElementChild!.firstChild!.nodeValue = 'changed';
  const changed = await stream.next();
  expect(changed.messages[230]?.text).toBe('changed');
  expect(read).toHaveBeenCalledTimes(1);
});
