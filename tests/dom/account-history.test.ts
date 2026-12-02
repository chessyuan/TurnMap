import type { Window as TestWindow } from 'happy-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { createAccountHistory, parseHistoryTranscript, readDirectoryPage } from '../../src/content/adapters/chatgpt/account-history';
import { controller, value } from './fixture';

function message(id: string, role: string, body: string, overrides: Record<string, unknown> = {}) {
  return { id, author: { role }, content: { content_type: 'text', parts: [body] },
    recipient: 'all', status: 'finished_successfully', ...overrides };
}
function tree(...rows: ReturnType<typeof message>[]) {
  const mapping: Record<string, { id: string; parent: string | null; message: unknown }> = {
    root: { id: 'root', parent: null, message: null },
  };
  let parent = 'root';
  for (const row of rows) {
    mapping[row.id] = { id: row.id, parent, message: row };
    parent = row.id;
  }
  return { id: 'example', title: 'Example', mapping, current_node: parent };
}
const q = message('q', 'user', 'Question\nline 2');
const a = message('a', 'assistant', '## Heading\n\n  answer');
const malformed = { ok: false, error: { code: 'ADAPTER_UNAVAILABLE' } };
const error = (code: string) => ({ ok: false, error: { code } });

it('reads the selected branch in original order and preserves actual public wording', () => {
  const raw = tree(message('s', 'system', 'private'), q, message('empty', 'assistant', ''),
    message('call', 'assistant', 'secret call', { recipient: 'browser' }),
    message('tool', 'tool', 'secret result'),
    message('hidden', 'assistant', 'hidden', { metadata: { is_visually_hidden_from_conversation: true } }),
    message('thought', 'assistant', 'thought', { channel: 'analysis' }),
    message('recap', 'assistant', '', { content: { content_type: 'reasoning_recap', text: 'internal' } }), a);
  raw.mapping.alternative = { id: 'alternative', parent: q.id, message: message('alternative', 'assistant', 'stale answer') };
  const result = value(parseHistoryTranscript(raw, 'archive', 'example'));
  expect(result).toEqual({
    source: 'archive', metadata: { conversationId: 'example', title: 'Example', url: 'https://chatgpt.com/c/example' },
    omittedParts: 0, messages: [
      { conversationId: 'example', messageId: 'q', role: 'user', state: 'final', text: 'Question\nline 2' },
      { conversationId: 'example', messageId: 'a', role: 'assistant', state: 'final', text: '## Heading\n\n  answer' },
    ],
  });
});

it('preserves multipart text, code, audio transcripts, attachment placeholders and streaming state', () => {
  const prompt = message('q', 'user', '', {
    metadata: { attachments: [{ id: 'file-123', name: 'diagram.png' }, { id: 'extra', name: 'table.csv' }] },
    content: { content_type: 'multimodal_text', parts: [
      'before', { content_type: 'image_asset_pointer', asset_pointer: 'file-service://file-123' },
      { content_type: 'text', text: 'after' }, { content_type: 'audio_transcription', text: 'subtitle' },
    ] },
  });
  const reply = message('a', 'assistant', '', { status: 'in_progress', content: { content_type: 'code', text: '  x();\n    y();' } });
  const parsed = value(parseHistoryTranscript(tree(prompt, reply), 'account'));
  expect(parsed.messages.map(row => [row.text, row.state])).toEqual([
    ['before\n[图片：diagram.png]\nafter\nsubtitle\n[附件：table.csv]', 'final'], ['  x();\n    y();', 'streaming'],
  ]);
  expect(parsed.omittedParts).toBe(2);
});

it('retains public progress before the final answer and withholds tool, analysis and hidden commentary', () => {
  const note = message('public', 'assistant', 'I will check both dates.', { channel: 'commentary' });
  const raw = tree(q, note, message('call', 'assistant', 'cmd', { channel: 'commentary', recipient: 'web.run' }),
    message('analysis', 'assistant', 'internal', { channel: 'analysis' }),
    message('thinking', 'assistant', 'internal', { channel: 'commentary', metadata: { reasoning_status: 'is_reasoning' } }),
    message('masked', 'assistant', 'internal', { channel: 'commentary', metadata: { is_visually_hidden_reasoning_group: true } }),
    message('instruction', 'user', 'internal', { metadata: { is_user_system_message: true } }), a);
  expect(value(parseHistoryTranscript(raw, 'archive')).messages.map(m => m.messageId)).toEqual(['q', 'public', 'a']);
  expect(parseHistoryTranscript(tree(q, message('mystery', 'assistant', 'unclassified', { channel: 'new-channel' }), a), 'archive'))
    .toMatchObject(malformed);
});

it('rejects disconnected, foreign, cyclic and truncated data', () => {
  const raw = tree(q, a);
  expect(parseHistoryTranscript({ ...raw, conversation_id: 'wrong' }, 'account', 'example')).toMatchObject(error('CONVERSATION_CHANGED'));
  expect(parseHistoryTranscript(raw, 'archive', 'other')).toMatchObject(error('CONVERSATION_CHANGED'));
  expect(parseHistoryTranscript({ ...raw, current_node: 'missing' }, 'archive')).toMatchObject(malformed);
  for (const parent of ['missing', 'a', 'paginated-root-previous', '__proto__']) {
    expect(parseHistoryTranscript({ ...raw, mapping: { ...raw.mapping,
      q: { ...raw.mapping.q, parent }, 'paginated-root-previous': { id: 'paginated-root-previous', parent: null, message: null },
    } }, 'archive')).toMatchObject(malformed);
  }
  expect(parseHistoryTranscript({ ...raw, mapping: { ...raw.mapping, a: { ...raw.mapping.a, id: 'changed' } } }, 'archive')).toMatchObject(malformed);
  expect(parseHistoryTranscript({ ...raw, mapping: { ...raw.mapping, a: { ...raw.mapping.a, message: { ...a, id: 'q' } } } }, 'archive')).toMatchObject(malformed);
});

it('distinguishes a tool-round preamble with a later answer from a missing or unknown visible body', () => {
  for (const missing of [
    tree(q, message('empty', 'assistant', ''), message('tool', 'tool', 'log')),
    tree(q, message('empty', 'assistant', ''), message('next', 'user', 'another'), a),
    tree(q, message('a', 'assistant', '', { content: { content_type: 'unrecognized', text: 'unverified' } })),
    tree(q, message('a', 'assistant', '', { content: { content_type: 'multimodal_text', parts: [{ file: 'unknown' }] } })),
    tree(message('q', 'user', '')), tree(message('tool', 'tool', 'record')),
  ]) expect(parseHistoryTranscript(missing, 'archive')).toMatchObject(malformed);
});

it('rejects a detached root, an empty interior node or a contradictory child edge on the selected path', () => {
  const raw = tree(q, a);
  for (const patch of [
    { a: { ...raw.mapping.a, parent: null } },
    { q: { ...raw.mapping.q, message: null } },
    { q: { ...raw.mapping.q, children: ['alternative'] } },
  ]) {
    expect(parseHistoryTranscript({ ...raw, mapping: { ...raw.mapping, ...patch } }, 'archive')).toMatchObject(malformed);
  }
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const session = () => json({ accessToken: 'fixture-session', account: { id: 'fixture-workspace' } });
const projectPath = '/backend-api/gizmos/snorlax/sidebar';
const catalogPath = '/backend-api/conversations';
function localServer(handle: (url: URL, init: RequestInit) => Response | Promise<Response>) {
  const requests = vi.fn(async (input: string, init: RequestInit) => {
    const url = new URL(input);
    expect(url.origin).toBe('https://chatgpt.com');
    expect(init).toMatchObject({ method: 'GET', mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store' });
    const headers = new Headers(init.headers);
    if (url.pathname === '/api/auth/session') {
      expect(headers.has('Authorization')).toBe(false);
      return session();
    }
    expect(headers.get('Authorization')).toBe('Bearer fixture-session');
    expect(headers.get('ChatGPT-Account-ID')).toBe('fixture-workspace');
    return handle(url, init);
  });
  vi.stubGlobal('fetch', requests);
  return requests;
}
afterEach(() => vi.unstubAllGlobals());

it('enumerates all active, archived and project pages without truncation and deduplicates by conversation ID', async () => {
  const chats = Array.from({ length: 231 }, (_, i) => ({ id: 'c-' + i, title: 'Title ' + i }));
  const activeOffsets: number[] = [];
  const archivedOffsets: number[] = [];
  localServer(url => {
    const params = url.searchParams;
    if (url.pathname === catalogPath) {
      const offset = Number(params.get('offset'));
      const archived = params.get('is_archived') === 'true';
      const pool = archived ? [chats[0], { id: 'archived', title: 'Archive only' }] : chats;
      (archived ? archivedOffsets : activeOffsets).push(offset);
      return json({ offset, total: pool.length, items: pool.slice(offset, offset + 37) });
    }
    if (url.pathname === projectPath) return params.get('cursor') ? json({ items: [{ gizmo: { id: 'g-p-second' } }], cursor: null }) :
      json({ items: [{ gizmo: { gizmo: { id: 'g-p-first' } } }], cursor: 'other projects' });
    if (url.pathname.endsWith('/g-p-first/conversations')) return params.get('cursor') ?
      json({ items: [{ id: 'project-only' }], cursor: null }) : json({ items: [chats[0]], cursor: 'older' });
    if (url.pathname.endsWith('/g-p-second/conversations')) return json({ items: [{ id: 'project-only' }, { id: 'second-project' }], cursor: null });
    throw new Error('unexpected path');
  });
  const list = value(await createAccountHistory().list(controller().signal));
  expect(activeOffsets).toEqual([0,37,74,111,148,185,222]);
  expect(archivedOffsets).toEqual([0]);
  expect(list.map(chat => chat.conversationId)).toEqual([...chats.map(chat => chat.id), 'archived', 'project-only', 'second-project']);
  expect(JSON.stringify(list)).not.toContain('fixture-session');
});

it('discards an unfinished catalog on stalled pagination or server failure', async () => {
  const first = [{ id: 'first' }];
  localServer(url => json({ offset: Number(url.searchParams.get('offset')), total: 2, items: first }));
  expect(await createAccountHistory().list(controller().signal)).toMatchObject(error('STALE_CURSOR'));
  localServer(url => url.pathname === catalogPath && url.searchParams.get('is_archived') === 'false' ?
    json({ items: first, total: 1 }) : json({ error: 'SENSITIVE_SERVER_MESSAGE' }, 429));
  const result = await createAccountHistory().list(controller().signal);
  expect(result).toMatchObject(error('BUSY'));
  expect(JSON.stringify(result)).not.toContain('SENSITIVE_SERVER_MESSAGE');
  localServer(url => url.pathname === catalogPath ? json({ items: [], total: 0 }) :
    json({ items: [{ gizmo: { id: 'g-p-first' } }], cursor: 'repeated' }));
  expect(await createAccountHistory().list(controller().signal)).toMatchObject(error('STALE_CURSOR'));
});

it('finishes offset pagination across changing totals, overlaps and global totals on an empty archived page', async () => {
  localServer(url => {
    if (url.pathname === projectPath) return json({ items: [], cursor: null });
    if (url.searchParams.get('is_archived') === 'true') return json({ items: [], offset: 0, total: 87 });
    switch (url.searchParams.get('offset')) {
      case '0': return json({ items: [{ id: 'first' }, { id: 'overlap' }], total: 93, has_more: true });
      case '2': return json({ items: [{ id: 'overlap' }, { id: 'last' }], total: 91, has_more: false });
      default: throw new Error('Unexpected offset');
    }
  });
  const result = value(await createAccountHistory().list(controller().signal));
  expect(result.map(row => row.conversationId)).toEqual(['first', 'overlap', 'last']);
});

it('follows next_cursor and numeric cursor for projects, including an empty intermediate page with a new cursor', async () => {
  const received: (string | null)[] = [];
  localServer(url => {
    if (url.pathname === catalogPath) return json({ items: [], total: 0 });
    if (url.pathname === projectPath) return json({ items: [{ gizmo: { id: 'g-p-cases' } }], cursor: null });
    const cursor = url.searchParams.get('cursor');
    received.push(cursor);
    if (cursor === '0' || cursor === null) return json({ items: [{ id: 'one' }], cursor: 1 });
    if (cursor === '1') return json({ items: [], next_cursor: 2, has_more: true });
    if (cursor === '2') return json({ items: [{ id: 'two' }, { id: 'one' }], next_cursor: 'final/tail', has_more: true });
    return json({ items: [{ id: 'three' }], has_more: false, next_cursor: null });
  });
  const result = value(await createAccountHistory().list(controller().signal));
  expect(result.map(row => row.conversationId)).toEqual(['one','two','three']);
  expect(received).toEqual(['0','1','2','final/tail']);
});

it('keeps healthy buckets and later projects when one project is forbidden or another has a stalled cursor', async () => {
  const hits: string[] = [];
  localServer(url => {
    hits.push(url.pathname);
    if (url.pathname === catalogPath) return json({ items: [{ id: url.searchParams.get('is_archived') === 'true' ? 'archive' : 'regular' }], has_more: false });
    if (url.pathname === projectPath) return json({ items: ['denied','loop','good'].map(key => ({ gizmo: { gizmo: { id: 'g-p-' + key, display: { name: key } } } })), cursor: null });
    if (url.pathname.endsWith('/g-p-denied/conversations')) return json({ error: 'PRIVATE_ERROR_BODY' }, 403);
    if (url.pathname.endsWith('/g-p-loop/conversations')) return json({ items: [{ id: 'seen' }], cursor: 'repeat', has_more: true });
    return json({ items: [{ id: 'project-only' }], has_more: false });
  });
  const result = value(await createAccountHistory().listCatalog!(controller().signal));
  expect(result.conversations.map(row => row.conversationId)).toEqual(expect.arrayContaining(['regular','archive','seen','project-only']));
  expect(hits.at(-1)).toContain('/g-p-good/');
  expect(result.warnings.join(' ')).toMatch(/denied/u);
  expect(result.warnings.join(' ')).toMatch(/loop/u);
  expect(JSON.stringify(result)).not.toContain('PRIVATE_ERROR_BODY');
  expect(await createAccountHistory().list(controller().signal)).toMatchObject({ ok: false });
});

it('accepts a duplicate-only offset window before a later chat and a numeric zero end cursor on the last project page', async () => {
  const offsets: string[] = [];
  localServer(url => {
    if (url.pathname === projectPath) return json({ items: [{ gizmo: { id: 'g-p-zero' } }], cursor: null });
    if (url.pathname !== catalogPath) return json({ items: [{ id: 'project' }], cursor: 0 });
    if (url.searchParams.get('is_archived') === 'true') return json({ items: [], total: 9000 });
    const offset = url.searchParams.get('offset')!;
    offsets.push(offset);
    if (offset === '0') return json({ offset, items: [{ id: 'first' }, { id: 'overlap' }], has_more: true });
    if (offset === '2') return json({ offset, items: [{ id: 'overlap' }], has_more: true });
    return json({ offset, items: [{ id: 'later' }], has_more: false });
  });
  const result = value(await createAccountHistory().listCatalog!(controller().signal));
  expect(offsets).toEqual(['0','2','3']);
  expect(result.warnings).toEqual([]);
  expect(result.conversations.map(row => row.conversationId)).toEqual(['first','overlap','later','project']);
});

it('retains good items after a malformed row and previews from a project whose remaining pages are unavailable', async () => {
  localServer(url => {
    if (url.pathname === projectPath) return json({ items: [{ gizmo: { id: 'g-p-preview' },
      conversations: { items: [{ id: 'preview' }] } }], cursor: null });
    if (url.pathname !== catalogPath) return json({}, 403);
    return url.searchParams.get('is_archived') === 'true' ? json({ items: [], has_more: false }) :
      json({ items: [{ id: 'first' }, { id: '../untrusted' }, { id: 'second' }], has_more: false });
  });
  const result = value(await createAccountHistory().listCatalog!(controller().signal));
  expect(result.conversations.map(row => row.conversationId)).toEqual(expect.arrayContaining(['first','second','preview']));
  expect(result.warnings.join(' ')).toMatch(/普通对话目录/u);
  expect(result.warnings.join(' ')).toMatch(/g-p-preview/u);
});

it('follows only verified projects in a sidebar mixed with custom GPTs, retaining nested project previews', async () => {
  const projectRequests: string[] = [];
  localServer(url => {
    if (url.pathname === catalogPath) return json({ items: [], total: 0 });
    if (url.pathname === projectPath) return json({ items: [
      { kind: 'gizmo', gizmo: { id: 'g-custom' }, conversations: { items: [{ id: 'custom-preview' }] } },
      { gizmo: { gizmo: { id: 'another-gpt', gizmo_type: 'gpt' } } },
      { gizmo: { gizmo: { id: 'g-p-identified' }, conversations: { items: [{ id: 'project-preview' }] } } },
      { gizmo: { id: 'typed-project', gizmo_type: 'snorlax' } },
    ], cursor: null });
    projectRequests.push(url.pathname);
    return json({ items: [{ id: url.pathname.includes('typed-project') ? 'typed-chat' : 'project-chat' }], cursor: null });
  });
  const result = value(await createAccountHistory().listCatalog!(controller().signal));
  expect(projectRequests).toEqual(['/backend-api/gizmos/g-p-identified/conversations', '/backend-api/gizmos/typed-project/conversations']);
  expect(result.conversations.map(row => row.conversationId)).toEqual(['project-preview','project-chat','typed-chat']);
  expect(result.warnings).toEqual([]);
});

it('on rate limit stops network enumeration and only adds validated current-chat and sidebar links', async () => {
  document.body.innerHTML = '<nav><a href="/c/sidebar?x=1#y"> Sidebar chat </a><a href="/g/g-p-test/c/in-project">Project chat</a>' +
    '<a href="/share/id">share</a><a href="https://other.example/c/cross">cross</a><a href="/c/sidebar">duplicate</a></nav>' +
    '<main><article><nav><a href="/c/in-answer">inline navigation</a></nav></article><a href="/c/inside">body</a></main>';
  const requests = localServer(url => {
    if (url.pathname !== catalogPath || url.searchParams.get('is_archived') !== 'false') throw new Error('Unexpected request after 429');
    return url.searchParams.get('offset') === '0' ? json({ items: [{ id: 'taken' }], has_more: true }) : json({}, 429);
  });
  const result = value(await createAccountHistory().listCatalog!(controller().signal));
  expect(result.conversations.map(row => row.conversationId).sort()).toEqual(['example','in-project','sidebar','taken']);
  expect(result.conversations.find(row => row.conversationId === 'sidebar')).toEqual(
    { conversationId:'sidebar', title:'Sidebar chat', url:'https://chatgpt.com/c/sidebar' });
  expect(requests).toHaveBeenCalledTimes(3);
  expect(result.warnings.join(' ')).toMatch(/频率|限流/u);
  expect(result.warnings.join(' ')).toMatch(/页面|侧栏/u);
});

it('returns partial catalog on a session failure with visible links, genuine failure with none, and never substitutes after abort', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => json({}, 401)));
  const source = createAccountHistory();
  const result = value(await source.listCatalog!(controller().signal));
  expect(result.conversations.map(row => row.conversationId)).toEqual(['example']);
  expect(result.warnings.join(' ')).toMatch(/登录/u);
  const aborted = controller(); aborted.abort();
  expect(await source.listCatalog!(aborted.signal)).toMatchObject(error('ABORTED'));
  history.replaceState({}, '', '/');
  expect(await source.listCatalog!(controller().signal)).toMatchObject(error('UNAVAILABLE'));
});

it('keeps credentials local, enforces origin and cancellation and fails on untrusted conversation IDs', async () => {
  const handle = localServer(() => json(tree(q, a)));
  const source = createAccountHistory();
  const aborted = controller();
  aborted.abort();
  expect(await source.list(aborted.signal)).toMatchObject(error('ABORTED'));
  expect(await source.read('../other', controller().signal)).toMatchObject(error('INVALID_INPUT'));
  (window as unknown as TestWindow).happyDOM.setURL('https://example.org/c/example');
  expect(await source.read('example', controller().signal)).toMatchObject(error('UNSUPPORTED_PAGE'));
  expect(handle).not.toHaveBeenCalled();
  (window as unknown as TestWindow).happyDOM.setURL('https://chatgpt.com/');
  const response = value(await source.read('example', controller().signal));
  expect(response.messages.map(m => m.messageId)).toEqual(['q', 'a']);
  expect(handle.mock.calls.map(([address]) => new URL(address).pathname)).toEqual(['/api/auth/session', '/backend-api/conversation/example']);
  expect(JSON.stringify(response)).not.toContain('fixture-session');
});

it('handles account login failures and in-flight cancellation without returning private response text', async () => {
  for (const status of [401, 403]) {
    const login = vi.fn(async () => json({ detail: 'private-site-error' }, status));
    vi.stubGlobal('fetch', login);
    const result = await createAccountHistory().read('example', controller().signal);
    expect(result).toMatchObject(error('UNAVAILABLE'));
    expect(JSON.stringify(result)).not.toContain('private-site-error');
    expect(login).toHaveBeenCalledTimes(1);
  }
  const ctrl = controller();
  let notifyStarted!: () => void;
  const started = new Promise<void>(resolve => { notifyStarted = resolve; });
  localServer((_url, init) => {
    notifyStarted();
    return new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(new Error('stopped'))));
  });
  const pending = createAccountHistory().list(ctrl.signal);
  await started;
  ctrl.abort();
  expect(await pending).toMatchObject(error('ABORTED'));
});

it('reports rate limits for a selected conversation without requesting another endpoint', async () => {
  const requests = localServer(() => json({ detail: 'private-site-response' }, 429));
  const result = await createAccountHistory().read('example', controller().signal);
  expect(result).toMatchObject(error('BUSY'));
  expect(requests).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(result)).not.toContain('private-site-response');
});

function historyPage(messages: ReturnType<typeof message>[], older: string | null, newer: boolean) {
  return { conversation_id: 'example', title: 'Paginated', current_node: 'last', messages,
    page_info: { has_previous_page: older !== null, has_next_page: newer, start_cursor: older } };
}
const last = message('last', 'assistant', 'Final');

it.each(['modern', 'legacy'] as const)('includes verified public identities without previews on the %s directory path', async kind => {
  const rows = [q, message('card', 'assistant', '', { content: { content_type: 'new_public_card', data: {} } }),
    message('waiting', 'assistant', '', { status: 'in_progress' }), message('note', 'assistant', '公开进度', { channel: 'commentary' }),
    message('sys', 'system', ''), message('tool', 'tool', 'tool output'), message('analysis', 'assistant', '', { channel: 'analysis' }),
    message('hidden', 'assistant', 'hidden', { metadata: { is_visually_hidden_from_conversation: true } }), last];
  const graph = tree(...rows);
  graph.mapping.sibling = { id: 'sibling', parent: q.id, message: message('sibling', 'assistant', '另一版本') };
  localServer(() => json(kind === 'modern' ? historyPage(rows, null, false) : graph));
  const page = value(await readDirectoryPage('example', null, 15, null, controller().signal));
  expect(page.publicMessageIds).toEqual(['q', 'card', 'waiting', 'note', 'last']);
  expect(page.items.map(row => row.messageId)).toEqual(['q','note','last']);
});

it('loads every page of a truncated conversation and verifies the tip before returning the combined branch', async () => {
  const requests = localServer(url => {
    if (url.pathname === '/backend-api/conversation/example') return json({ ...tree(q), current_node: 'paginated-root' });
    if (url.pathname !== catalogPath + '/example') throw new Error('unexpected URL');
    return json(url.searchParams.has('before') ? historyPage([q, a], null, true) : historyPage([a, last], 'earlier/?', false));
  });
  const result = value(await createAccountHistory().read('example', controller().signal));
  expect(result.messages.map(row => row.messageId)).toEqual(['q', 'a', 'last']);
  expect(requests.mock.calls.map(([url]) => new URL(url).searchParams.get('before'))).toEqual([null, null, null, 'earlier/?', null]);
});

it('refuses stale page boundaries, foreign detail records and unconfirmed cursor shapes', async () => {
  const source = createAccountHistory();
  localServer(() => json({ ...tree(q, a), id: 'unexpected' }));
  expect(await source.read('example', controller().signal)).toMatchObject(error('CONVERSATION_CHANGED'));
  localServer(url => url.pathname === '/backend-api/conversation/example' ? json({}, 404) :
    json(url.searchParams.has('before') ? historyPage([last], 'older', true) : historyPage([last], 'older', false)));
  expect(await source.read('example', controller().signal)).toMatchObject(error('STALE_CURSOR'));
  let windows = 0;
  localServer(url => {
    if (url.pathname === '/backend-api/conversation/example') return json({}, 405);
    if (url.searchParams.has('before')) return json(historyPage([q], null, true));
    return json(historyPage(windows++ === 0 ? [last] : [message('edited', 'assistant', 'changed')], 'older', false));
  });
  expect(await source.read('example', controller().signal)).toMatchObject(error('STALE_CURSOR'));
  localServer(url => url.pathname === '/backend-api/conversation/example' ? json({}, 404) :
    json({ messages: [q, a], page_info: { has_previous_page: true, has_next_page: false } }));
  expect(await source.read('example', controller().signal)).toMatchObject(malformed);
});

it('accepts a verified tree from the alternate detail route when the singular endpoint is unavailable', async () => {
  localServer(url => url.pathname === '/backend-api/conversation/example' ? json({}, 404) : json(tree(q, a)));
  const transcript = value(await createAccountHistory().read('example', controller().signal));
  expect(transcript.messages.map(row => row.messageId)).toEqual(['q', 'a']);
});
