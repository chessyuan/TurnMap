import type { Page } from '@playwright/test';
import { conversationId, url } from './conversation';

export interface Turn {
  key: string;
  question: string;
  answer: string;
  answerKey?: string;
}

export const rounds = (name: string, count: number): Turn[] => Array.from({ length: count }, (_, i) => ({
  key: 'q-' + [...name].map(c => c.codePointAt(0)!.toString(16)).join('-') + '-' + i,
  question: name + '提问' + (i + 1), answer: name + '回答' + (i + 1),
}));

export async function branchPage(page: Page, initial: Turn[], visibleFrom = 0, useAria = true,
  graph?: (id: string, selected: Turn[]) => object) {
  const id = conversationId();
  let selected = initial;
  let server = initial;
  let olderGate: Promise<void> | undefined;
  const address = url(id);
  function records(items: Turn[]) {
    return items.flatMap(t => [
      { id: t.key, author: { role: 'user' }, content: { content_type: 'text', parts: [t.question] } },
      { id: t.answerKey ?? t.key + '-a', author: { role: 'assistant' }, content: { content_type: 'text', parts: [t.answer] } },
    ].filter(message => message.content.parts[0]));
  }
  await page.route('https://chatgpt.com/api/auth/session', r => r.fulfill({ json: { accessToken: 'test-fixture' } }));
  await page.route('https://chatgpt.com/backend-api/conversation/' + id, r => r.fulfill({ status: 404 }));
  await page.route('https://chatgpt.com/backend-api/conversations/' + id + '**', async r => {
    const q = new URL(r.request().url()).searchParams;
    const branch = server;
    if (graph) {
      await r.fulfill({ json: graph(id, branch) });
      return;
    }
    const before = Number(q.get('before') ?? branch.length);
    const start = Math.max(0, before - Number(q.get('num_turns')));
    if (q.has('before') && olderGate) await olderGate;
    await r.fulfill({ json: { conversation_id: id, current_node: records(branch).at(-1)!.id,
      messages: records(branch.slice(start, before)), page_info: {
        has_next_page: false, has_previous_page: start > 0, start_cursor: start > 0 ? String(start) : null,
      } } }).catch(() => {}); // A branch change may cancel the outstanding site request.
  });
  await page.route(address + '**', r => r.fulfill({ contentType: 'text/html; charset=utf-8', body:
    '<!doctype html><meta charset="utf-8"><title>编辑对话</title><style>article{min-height:65px}body{margin:12px}</style>' +
    '<main><div role="feed" data-thread-find-target="conversation"></div><form id="composer">' +
    '<textarea aria-label="新提问"></textarea><button>发送</button></form></main>' }));

  // Render a real edit form and separate the unmount and the new response by a frame.
  async function mount(initialTurns: Turn[], first: number) {
    await page.evaluate(({ initialTurns, first, useAria }) => {
      type View = { turns: Turn[]; from: number; until?: number };
      const feed = document.querySelector<HTMLElement>('[role="feed"]')!;
      let current: View = { turns: initialTurns, from: first };
      let pending: View | undefined;
      function paint(view: View) {
        current = view;
        const rows: HTMLElement[] = [];
        for (const [i, turn] of view.turns.entries()) {
          if (i < view.from || i >= (view.until ?? view.turns.length)) continue;
          for (const role of ['user', 'assistant'] as const) {
            if (role === 'assistant' && !turn.answer) continue;
            const article = document.createElement('article');
            article.dataset.turnKey = turn.key;
            const pos = i * 2 + (role === 'user' ? 1 : 2);
            if (useAria) {
              article.setAttribute('aria-posinset', String(pos));
              article.setAttribute('aria-setsize', String(view.turns.length * 2));
            }
            const node = document.createElement('div');
            const msgId = role === 'user' ? turn.key : turn.answerKey ?? turn.key + '-a';
            node.dataset.chatgptSearchUnitKey = turn.key + ':' + role;
            node.dataset.chatgptSearchMessageIds = msgId;
            const body = document.createElement('div');
            if (role === 'user') body.dataset.userMessageBubble = 'true';
            else body.dataset.responseBody = 'true';
            body.textContent = role === 'user' ? turn.question : turn.answer;
            node.append(body);
            article.append(node);
            function control(label: string, handler: () => void) {
              const button = document.createElement('button');
              button.setAttribute('aria-label', label);
              button.textContent = label;
              button.onclick = handler;
              article.append(button);
            }
            if (role === 'user') control('Edit message', () => {
              const field = document.createElement('textarea');
              field.setAttribute('aria-label', '编辑提问');
              field.value = turn.question;
              article.append(field);
              control('Save & Submit', () => {
                if (!pending || pending.turns[i]?.question !== field.value) throw new Error('Unexpected edit');
                article.querySelector('textarea')?.remove();
                // The old suffix disappears before the newly created IDs are rendered.
                paint({ turns: view.turns.slice(0, i), from: view.from });
                requestAnimationFrame(apply);
              });
            });
            control('Previous response', apply);
            control('Next response', apply);
            rows.push(article);
          }
        }
        feed.replaceChildren(...rows);
      }
      function apply() { if (pending) { const next = pending; pending = undefined; paint(next); } }
      window.addEventListener('site-stage', e => { pending = (e as CustomEvent<View>).detail; });
      window.addEventListener('site-window', e => { paint({ ...current, ...(e as CustomEvent<Partial<View>>).detail }); });
      document.querySelector<HTMLFormElement>('#composer')!.onsubmit = e => { e.preventDefault(); apply(); };
      paint(current);
    }, { initialTurns, first, useAria });
  }
  await page.goto(address);
  await mount(selected, visibleFrom);
  async function stage(turns: Turn[], from = 0) {
    selected = turns;
    await page.evaluate(view => window.dispatchEvent(new CustomEvent('site-stage', { detail: view })), { turns, from });
  }
  const article = (key: string) => page.locator('article').filter({ has: page.locator('[data-chatgpt-search-message-ids="' + key + '"]') });
  return { id, address, article, rail: page.getByRole('listbox', { name: '提问导航' }),
    server: (turns: Turn[]) => { server = turns; },
    gate: (gate: Promise<void>) => { olderGate = gate; },
    async edit(key: string, turns: Turn[], from = 0) {
      await stage(turns, from);
      const row = article(key);
      await row.getByRole('button', { name: 'Edit message' }).click();
      await row.getByRole('textbox', { name: '编辑提问' }).fill(turns.at(-1)!.question);
      await row.getByRole('button', { name: 'Save & Submit' }).click();
    },
    async version(key: string, direction: 'Previous' | 'Next', turns: Turn[], from = 0) {
      await stage(turns, from);
      await article(key).getByRole('button', { name: direction + ' response' }).click();
    },
    async send(turns: Turn[], from = 0) {
      await stage(turns, from);
      await page.getByRole('textbox', { name: '新提问' }).fill(turns.at(-1)!.question);
      await page.getByRole('button', { name: '发送', exact: true }).click();
    },
    async stream(key: string, text: string) {
      await article(key).locator('[data-response-body]').evaluate((node, text) => { node.textContent = text; }, text);
    },
    async window(from: number, until: number) {
      await page.evaluate(detail => window.dispatchEvent(new CustomEvent('site-window', { detail })), { from, until });
    },
    async reopen(turns: Turn[], from = 0) {
      selected = server = turns;
      await page.reload();
      await mount(turns, from);
    },
  };
}
