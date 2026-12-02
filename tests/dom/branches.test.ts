import { expect, it } from 'vitest';
import { delivered, ids, observe, thread, turn } from './fixture';

function round(q: string, a: string) {
  const article = document.createElement('article');
  article.dataset.turnKey = q;
  article.innerHTML = '<div data-chatgpt-search-unit-key="x:user"><div data-user-message-bubble="true">同一问题</div>' +
    '<button aria-label="Edit message"></button><button aria-label="Previous version"></button></div>' +
    '<div data-chatgpt-search-unit-key="y:assistant"><div data-response-body>回答</div>' +
    '<button aria-label="Regenerate response"></button></div>';
  article.children[0]!.setAttribute('data-chatgpt-search-message-ids', q);
  article.children[1]!.setAttribute('data-chatgpt-search-message-ids', a);
  return article;
}

it('marks the first changed semantic slot even when two questions have identical text', async () => {
  const row = (id: string, pos: number) => turn(id, '相同', pos % 2 ? 'user' : 'assistant', pos);
  thread().append(row('q1', 1), row('a1', 2), row('q2', 3), row('a2', 4), row('q3', 5));
  const stream = observe(); await stream.next();
  thread().replaceChildren(row('q1', 1), row('a1', 2), row('q2b', 3), row('a2b', 4));
  expect((await stream.next()).branchSwitch).toEqual({ previousMessageId: 'q2', nextMessageId: 'q2b', predecessorId: 'a1' });
  thread().append(row('q4', 5));
  expect((await stream.next()).branchSwitch).toBeUndefined();
  thread().replaceChildren(row('q0', 1), row('a0', 2));
  expect((await stream.next()).branchSwitch).toEqual({ previousMessageId: 'q1', nextMessageId: 'q0', predecessorId: null });
});

it('separates a mid-list same-slot replacement from virtual reindexing and unmounted gaps', async () => {
  thread().append(turn('a', 'a', 'assistant', 40));
  const stream = observe(); await stream.next();
  thread().replaceChildren(turn('b', 'b', 'assistant', 40));
  expect((await stream.next()).branchSwitch).toEqual({ previousMessageId: 'a', nextMessageId: 'b' });
  thread().replaceChildren(turn('b', 'b', 'assistant', 42), turn('c', 'c', 'assistant', 40));
  expect((await stream.next()).branchSwitch).toBeUndefined();
  thread().replaceChildren(turn('b', 'b', 'assistant'), turn('far', 'far'));
  expect((await stream.next()).branchSwitch).toBeUndefined();
  thread().replaceChildren(turn('b', 'b', 'assistant'), turn('further', 'further'));
  expect((await stream.next()).branchSwitch).toBeUndefined();
});

it('retains the edited message through editor mount, save, unmount and a fresh first turn without ARIA', async () => {
  const old = round('q1', 'a1');
  thread().append(old, round('q2', 'a2'));
  const stream = observe(); expect(ids(await stream.next())).toEqual(['q1', 'a1', 'q2', 'a2']);
  old.querySelector<HTMLButtonElement>('[aria-label="Edit message"]')!.click();
  old.children[0]!.innerHTML = '<textarea>同一问题</textarea><button>Save &amp; Submit</button><button>Cancel</button>';
  expect(ids(await stream.next())).toEqual(['a1', 'q2', 'a2']);
  old.querySelector('button')!.click();
  thread().replaceChildren(); await delivered();
  thread().append(round('q1b', 'a1b'));
  const changed = await stream.next();
  expect(ids(changed)).toEqual(['q1b', 'a1b']);
  expect(changed.branchSwitch).toEqual({ previousMessageId: 'q1', nextMessageId: 'q1b' });
});

it('locates a regenerated answer within the same current question, including a later switch back', async () => {
  const first = round('q', 'old');
  thread().append(first, round('later', 'later-answer'));
  const stream = observe(); await stream.next();
  first.querySelector<HTMLButtonElement>('[aria-label="Regenerate response"]')!.click();
  thread().replaceChildren(round('q', 'new'));
  expect((await stream.next()).branchSwitch).toEqual({ previousMessageId: 'old', nextMessageId: 'new', predecessorId: 'q' });
  thread().replaceChildren(round('q', 'old'), round('later', 'later-answer'));
  expect((await stream.next()).branchSwitch).toEqual({ previousMessageId: 'new', nextMessageId: 'old', predecessorId: 'q' });
});

it('drops cancelled edits and does not infer a new branch from a shared window edge', async () => {
  const first = round('q', 'a'), second = round('old', 'reply');
  thread().append(first, second);
  const stream = observe(); await stream.next();
  second.querySelector<HTMLButtonElement>('[aria-label="Edit message"]')!.click();
  const cancel = document.createElement('button');
  cancel.textContent = 'Cancel'; second.append(cancel); cancel.click();
  second.replaceWith(round('far', 'far-reply'));
  expect((await stream.next()).branchSwitch).toBeUndefined();
});

it('ties a native previous-version action to the right question after all React wrappers are replaced', async () => {
  const wrapper = (node: Element) => {
    const el = document.createElement('div'); el.append(node); return el;
  };
  thread().append(wrapper(round('before', 'before-a')), wrapper(round('q', 'a')), wrapper(round('old-tail', 'old-tail-a')));
  const stream = observe(); await stream.next();
  thread().children[1]!.querySelector<HTMLButtonElement>('[aria-label="Previous version"]')!.click();
  thread().replaceChildren(wrapper(round('before', 'before-a')), wrapper(round('q-alt', 'a-alt')), wrapper(round('alt-tail', 'alt-tail-a')));
  expect((await stream.next()).branchSwitch).toMatchObject({ previousMessageId: 'q', nextMessageId: 'q-alt' });
});

it('keeps a submitted edit across an unanchored transitional render before the replacement question mounts', async () => {
  const target = round('q', 'a');
  thread().append(target);
  const stream = observe(); await stream.next();
  target.querySelector<HTMLButtonElement>('[aria-label="Edit message"]')!.click();
  const save = document.createElement('button'); save.textContent = 'Save & Submit';
  target.append(save); save.click();
  const pending = round('q-new', 'a-new');
  pending.firstElementChild!.querySelector('[data-user-message-bubble]')!.remove();
  thread().replaceChildren(pending);
  await delivered();
  pending.firstElementChild!.insertAdjacentHTML('afterbegin', '<div data-user-message-bubble="true">改过的提问</div>');
  const change = await stream.next();
  expect(change.branchSwitch).toMatchObject({ previousMessageId: 'q', nextMessageId: 'q-new' });
});

it('preserves fork evidence when a streaming update coalesces before the consumer reads it', async () => {
  thread().append(round('q', 'old'));
  const stream = observe(); await stream.next();
  const replacement = round('q', 'new');
  thread().replaceChildren(replacement);
  await delivered();
  replacement.querySelector('[data-response-body]')!.textContent = '回答追加';
  await delivered();
  const next = await stream.next();
  expect(next.branchSwitch).toEqual({ previousMessageId: 'old', nextMessageId: 'new', predecessorId: 'q' });
  expect(next.messages[1]?.text).toBe('回答追加');
});

function separate(q: string, a: string) {
  const combined = round(q, a);
  return [...combined.children].map(body => {
    const article = document.createElement('article');
    article.dataset.turnKey = q;
    article.append(body);
    for (const button of body.querySelectorAll('button')) article.append(button);
    return article;
  });
}

it('detects an alternative answer if a saved edit optimistically reuses the original user ID', async () => {
  const [q, a] = separate('old-q', 'old-a');
  thread().append(q!, a!, ...separate('old-tail', 'old-tail-a'));
  const stream = observe(); await stream.next();
  const edit = q!.querySelector<HTMLButtonElement>('[aria-label="Edit message"]')!;
  edit.setAttribute('aria-label', '编辑消息'); edit.click();
  const save = document.createElement('button'); save.textContent = '保存并提交'; q!.append(save); save.click();
  q!.querySelector('[data-user-message-bubble]')!.textContent = '真正修改过的提问';
  expect((await stream.next()).branchSwitch).toBeUndefined();
  thread().replaceChildren(...separate('old-q', 'new-a'));
  expect((await stream.next()).branchSwitch).toEqual({ previousMessageId: 'old-a', nextMessageId: 'new-a', predecessorId: 'old-q' });
  thread().replaceChildren(...separate('new-q', 'new-a'));
  expect((await stream.next()).branchSwitch).toMatchObject({ previousMessageId: 'old-q', nextMessageId: 'new-q' });
});

it('identifies a native answer version without ARIA positions or a preceding button click', async () => {
  thread().append(...separate('q', 'a1'), ...separate('old-tail', 'old-tail-a'));
  const stream = observe(); await stream.next();
  thread().replaceChildren(...separate('q', 'a2'));
  expect((await stream.next()).branchSwitch).toEqual({ previousMessageId: 'a1', nextMessageId: 'a2', predecessorId: 'q' });
});

it('scopes the localized version control to the question on which the site displayed it', async () => {
  const [q, a] = separate('q', 'a');
  thread().append(...separate('earlier', 'earlier-a'), q!, a!);
  const stream = observe(); await stream.next();
  const button = document.createElement('button'); button.setAttribute('aria-label', '上一个回复'); q!.append(button); button.click();
  thread().replaceChildren(...separate('earlier', 'earlier-a'), ...separate('q-alt', 'a-alt'));
  expect((await stream.next()).branchSwitch).toMatchObject({ previousMessageId: 'q', nextMessageId: 'q-alt' });
});

/** Public virtualizer rows contain two real search units and both articles share the site's turn key. */
function virtualRound(id: string, count?: string) {
  const shell = document.createElement('div'), row = document.createElement('div');
  shell.append(row);
  for (const [i, role] of (['user', 'assistant'] as const).entries()) {
    const article = document.createElement('article'); article.dataset.turnKey = 'turn-' + id;
    const unit = document.createElement('div');
    unit.dataset.chatgptSearchUnitKey = 'turn-' + id + ':' + i + ':' + role;
    unit.dataset.chatgptSearchMessageIds = role === 'user' ? id : id + '-a';
    unit.innerHTML = role === 'user' ? '<div data-user-message-bubble="true">重复的提问</div>' : '<div data-response-body>回答</div>';
    if (role === 'user' && count) {
      const [index, total] = count.split('/').map(Number);
      const actions = document.createElement('div');
      actions.innerHTML = '<button aria-label="Edit message">编辑</button><button aria-label="Previous version">上一版本</button>' +
        '<span>' + count + '</span><button aria-label="Next version">下一版本</button>';
      actions.querySelector<HTMLButtonElement>('[aria-label="Previous version"]')!.disabled = index === 1;
      actions.querySelector<HTMLButtonElement>('[aria-label="Next version"]')!.disabled = index === total;
      unit.append(actions);
    }
    article.append(unit); row.append(article);
  }
  return shell;
}

it('restores a known native version when virtualization removes the preceding turn and its mounting slots in one frame', async () => {
  const p7 = virtualRound('p7'), original = virtualRound('old', '1 / 1');
  thread().append(p7, original, virtualRound('tail1'), virtualRound('tail2'));
  const stream = observe(); await stream.next();
  const edit = original.querySelector<HTMLButtonElement>('[aria-label="Edit message"]')!;
  edit.click(); edit.textContent = 'Save & Submit'; edit.setAttribute('aria-label', 'Save & Submit'); edit.click();
  const changed = virtualRound('edit1', '2 / 2');
  thread().replaceChildren(virtualRound('p7'), changed);
  expect((await stream.next()).branchSwitch).toMatchObject({ previousMessageId: 'old', nextMessageId: 'edit1' });
  thread().append(virtualRound('follow1')); await stream.next();
  changed.querySelector<HTMLButtonElement>('[aria-label="Previous version"]')!.click();
  // The new first mounted row has no preceding sibling. The old action's mounted parent and neighbor both detach.
  thread().replaceChildren(virtualRound('old', '1 / 2'), virtualRound('tail1'), virtualRound('tail2'));
  expect((await stream.next()).branchSwitch).toEqual({ previousMessageId: 'edit1', nextMessageId: 'old' });
});

it.each([true, false])('requests site verification once for an unseen version when the first physical slot is reused (%s)', async firstMounted => {
  const edited = virtualRound('already-edited', '2 / 2');
  if (!firstMounted) thread().append(virtualRound('previous-edge'));
  thread().append(edited, virtualRound('edit-followup'));
  const stream = observe(); await stream.next();
  edited.querySelector<HTMLButtonElement>('[aria-label="Previous version"]')!.click();
  const alternative = virtualRound('newly-mounted', '1 / 2');
  // Two possible controls with identical version counts. Neither new identity is known to be the sibling.
  thread().replaceChildren(alternative, virtualRound('other-edited-turn', '1 / 2'));
  const checked = await stream.next();
  expect(checked.branchSwitch).toBeUndefined();
  expect(checked.branchCheck).toEqual({ previousMessageId: 'already-edited' });
  alternative.querySelector('[data-response-body]')!.textContent = '新的输出';
  const later = await stream.next();
  expect(later.branchCheck).toBeUndefined();
  expect(later.branchSwitch).toBeUndefined();
});
