import type { Page } from '@playwright/test';
import { test, expect } from '../support/extension';
import { conversationId, openConversation, openHeadings, url } from '../e2e/integration/conversation';

async function openTimeline(page: Page, native: boolean) {
  const id = conversationId();
  const rows = Array.from({ length: 24 }, (_, i) =>
    '<div data-turn-key="q' + i + '"><div data-chatgpt-search-unit-key="turn-' + i + ':user" data-chatgpt-search-message-ids="q' + i + '">' +
    '<div data-user-message-bubble="true">继续</div></div><section></section></div>').join('');
  const timeline = native ? 'data-app-action-timeline-scroll role="region"' : '';
  const transcript = native ? 'data-thread-find-target="conversation" data-chatgpt-conversation-selection-target="' + id + '"' : '';
  await page.route('https://chatgpt.com/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body:
    '<!doctype html><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0}#feed{height:400px;width:640px;overflow:auto;overflow-anchor:none}' +
    '[data-user-message-bubble]{height:40px}section{min-height:240px}footer{height:600px}</style>' +
    '<main><div id="feed" ' + timeline + '><div ' + transcript + '>' + rows + '<footer></footer></div></div></main>' }));
  await page.goto(url(id) + '?keep=1#kept');
  const rail = page.getByRole('listbox', { name: '提问导航' });
  await expect(rail.getByRole('option').first()).toHaveAttribute('aria-setsize', '24');
  await rail.press('End');
  return rail.getByRole('option', { name: '提问 24，继续', exact: true });
}

async function watchScroll(page: Page) {
  return page.locator('#feed').evaluateHandle(feed => {
    const stats = { returns: 0, crossings: 0, frames: 0, requests: [] as string[], maxDrift: 0 };
    const target = () => feed.querySelector<HTMLElement>('[data-chatgpt-search-message-ids="q23"]')!;
    const sizing = feed.querySelector('section')!;
    let native = false, zone = 0, landing: number | undefined;
    function sample() {
      const next = feed.scrollTop < 300 ? 0 : feed.scrollTop > 2500 ? 1 : zone;
      if (zone !== next) stats.crossings++;
      zone = next;
      if (landing !== undefined) stats.maxDrift = Math.max(stats.maxDrift, Math.abs(target().getBoundingClientRect().top - landing));
      stats.frames++;
      requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
    let timer = 0;
    feed.addEventListener('scroll', () => {
      // A host with an existing reading anchor remeasures a virtual row and restores its original passage.
      if (native || timer || feed.scrollTop < 2500) return;
      timer = window.setTimeout(() => {
        timer = 0;
        if (native) return;
        stats.returns++;
        sizing.style.height = (stats.returns % 2 ? 280 : 284) + 'px';
        feed.scrollTop = 0;
      }, 95);
    });
    window.addEventListener('popstate', () => {
      const address = new URL(location.href);
      const id = address.searchParams.get('messageId');
      if (!id) return;
      stats.requests.push(id);
      native = true;
      // The router/virtualizer owns all scrolls while resolving its message link.
      window.setTimeout(() => {
        if (!target() || id !== 'q23') return;
        const align = () => { feed.scrollTop += target().getBoundingClientRect().top - feed.getBoundingClientRect().top - 54; };
        align();
        landing = target().getBoundingClientRect().top;
        address.searchParams.delete('messageId');
        history.replaceState(history.state, '', address);
        let parts = 0;
        function stream() {
          const p = document.createElement('p');
          p.textContent = '这段长回答在选中的提问上方分批排版。'.repeat(100);
          sizing.append(p);
          align();
          if (++parts < 32) setTimeout(stream, 22);
        }
        setTimeout(stream, 50);
      }, 140);
    });
    return stats;
  });
}

for (const resumed of [false, true]) test('the router cannot reset a mounted jump to the first turn, resumed=' + resumed, async ({ page }) => {
  const last = await openTimeline(page, true);
  const feed = page.locator('#feed');
  await feed.evaluate(el => {
    el.scrollTop = 2950;
    window.addEventListener('popstate', () => {
      if (!location.search.includes('messageId')) return;
      el.dataset.request = 'sent';
      el.scrollTop = 0;
    });
  });
  if (resumed) await page.evaluate(() => {
    document.dispatchEvent(new Event('freeze'));
    document.dispatchEvent(new Event('resume'));
  });
  const path = await feed.evaluateHandle(el => {
    const stops = [el.scrollTop];
    el.addEventListener('scroll', () => stops.push(el.scrollTop));
    return stops;
  });
  await last.click();
  await page.waitForTimeout(750);
  const stops = await path.jsonValue();
  console.info('Resumed route', stops, await page.locator('.tm-rail-status').textContent());
  expect(Math.min(...stops)).toBe(2950);
  expect(await feed.getAttribute('data-request')).toBe(resumed ? null : 'sent');
  await expect(page.locator('[data-chatgpt-search-message-ids="q23"]')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.tm-rail-status')).toBeEmpty();
  await expect(page).toHaveURL(/\?keep=1#kept$/);
});

test('unrelated scroll events cannot extend a stalled native jump', async ({ page }) => {
  const last = await openTimeline(page, true);
  await page.locator('#feed').evaluate(el => {
    const timer = window.setInterval(() => el.dispatchEvent(new Event('scroll')), 75);
    window.setTimeout(() => clearInterval(timer), 3500);
  });
  await last.click();
  await expect(page.locator('[data-chatgpt-search-message-ids="q23"]')).toBeInViewport({ ratio: 1, timeout: 1250 });
  await expect(page.locator('.tm-rail-status')).toBeEmpty();
  await expect(page).toHaveURL(/\?keep=1#kept$/u);
});

test('reselects the active timeline when the same chat keeps its old scroll container mounted', async ({ page }) => {
  const last = await openTimeline(page, true);
  await page.locator('#feed').evaluate(old => {
    const live = old.cloneNode(true) as HTMLElement;
    old.id = 'retired';
    old.style.display = 'none';
    old.after(live);
    live.scrollTop = 3200;
  });
  await last.click();
  await expect(page.locator('#feed [data-chatgpt-search-message-ids="q23"]')).toBeInViewport({ ratio: 1, timeout: 1100 });
  await expect(page.locator('.tm-rail-status')).toBeEmpty();
  expect(await page.locator('#retired').evaluate(el => el.scrollTop)).toBe(0);
});

test('an already present message link is delivered again on an explicit click', async ({ page }) => {
  const last = await openTimeline(page, true);
  const href = await last.getAttribute('href');
  await page.locator('#feed').evaluate((el, href) => {
    const question = el.querySelector('[data-chatgpt-search-message-ids="q23"]')!;
    const slot = question.parentElement!;
    question.remove();
    history.replaceState(history.state, '', href);
    window.addEventListener('popstate', () => {
      const url = new URL(location.href);
      if (url.searchParams.get('messageId') !== 'q23') return;
      slot.prepend(question);
      question.scrollIntoView();
      url.searchParams.delete('messageId');
      history.replaceState(history.state, '', url);
    });
  }, href!);
  await last.click();
  await expect(page.locator('[data-chatgpt-search-message-ids="q23"]')).toBeInViewport({ ratio: 1, timeout: 1000 });
  await expect(page.locator('.tm-rail-status')).toBeEmpty();
});

test('uses one native message link and makes no return trips during long-answer hydration', async ({ page }) => {
  const last = await openTimeline(page, true);
  const stats = await watchScroll(page);
  const entries = await page.evaluate(() => history.length);
  await last.click();
  await page.waitForTimeout(1550);
  const trace = await stats.jsonValue();
  console.log('Native message navigation trace', trace);
  expect(trace.returns).toBe(0);
  expect(trace.crossings).toBe(1);
  expect(trace.frames).toBeGreaterThan(10);
  expect(trace.requests).toEqual(['q23']);
  expect(trace.maxDrift).toBeLessThanOrEqual(2);
  await expect(page.locator('[data-chatgpt-search-message-ids="q23"]')).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => ({ query: location.search, hash: location.hash, entries: history.length })))
    .toEqual({ query: '?keep=1', hash: '#kept', entries });
});

for (const initial of ['visible', 'offscreen', 'under header']) test('locates a mounted new prompt before native indexing: ' + initial, async ({ page }) => {
  await openTimeline(page, true);
  const live = page.getByRole('option', { name: '提问 25，刚刚发送', exact: true });
  await page.locator('#feed').evaluate((feed, initial) => {
    const footer = feed.querySelector('footer')!;
    const prompt = document.createElement('p');
    prompt.dataset.messageId = 'just-sent';
    prompt.dataset.messageAuthorRole = 'user';
    prompt.textContent = '刚刚发送';
    footer.before(prompt);
    const header = document.createElement('header');
    header.style.cssText = 'position:fixed;inset:0 auto auto 0;width:640px;height:52px;background:white;z-index:2';
    document.body.append(header);
    if (initial === 'visible') prompt.scrollIntoView({ block: 'center' });
    if (initial === 'under header') prompt.scrollIntoView({ block: 'start' });
    // This host has no entry for the freshly committed message in its native route table.
  }, initial);
  await expect(live).toHaveAttribute('href', /messageId=just-sent/);
  const prompt = page.locator('[data-message-id="just-sent"]');
  if (initial !== 'offscreen') await expect(prompt).toBeInViewport({ ratio: 1 });
  else await expect(prompt).not.toBeInViewport();
  await live.click();
  await expect(prompt).toBeInViewport({ ratio: 1, timeout: 1200 });
  await expect.poll(() => prompt.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + 4));
  }), { timeout: 1200 }).toBe(true);
  await expect(page.locator('.tm-rail-status')).toBeEmpty({ timeout: 1200 });
  expect(new URL(page.url()).searchParams.has('messageId')).toBe(false);
});

const submittedCases = [[0, 'button'], [0, 'Enter'], [2, 'button'], [1, 'history'],
  [0, 'site button'], [0, 'site Enter'], [2, 'site button']] as const;
for (const [existing, action] of submittedCases) test('checks the offscreen prompt before native registration, existing turns ' + existing + ', ' + action, async ({ page }) => {
  const id = conversationId();
  const row = (key: string) => '<p data-message-author-role="user" data-message-id="' + key + '">' + key + '</p>';
  const seed = Array.from({ length: existing }, (_, i) => row('old-' + (i + 1))).join('');
  const composer = action.startsWith('site') ?
    '<form data-thread-find-composer="true"><div class="ProseMirror" contenteditable="true" role="textbox" aria-multiline="true"></div><button type="submit">发送</button></form>' :
    '<form><textarea id="prompt-textarea"></textarea><button data-testid="send-button">发送</button></form>';
  await page.route('https://chatgpt.com/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body:
    '<!doctype html><style>#feed{height:280px;width:600px;overflow:auto;overflow-anchor:none}footer{height:1400px}</style>' +
    '<main><div id="feed" data-app-action-timeline-scroll role="region"><div data-thread-find-target="conversation" ' +
    'data-chatgpt-conversation-selection-target="' + id + '">' + seed + '<footer></footer></div></div></main>' +
    composer }));
  // A first send can change the new-chat URL before the extension sees its first mounted message.
  await page.goto(existing ? url(id) : 'https://chatgpt.com/');
  await page.locator('form').evaluate((form, id) => {
    const input = form.querySelector<HTMLElement>('textarea,[contenteditable]')!;
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        (form as HTMLFormElement).requestSubmit();
      }
    });
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (location.pathname === '/') history.pushState({}, '', '/c/' + id);
      const prompt = document.createElement('p');
      prompt.dataset.messageAuthorRole = 'user';
      prompt.dataset.messageId = prompt.textContent = input instanceof HTMLTextAreaElement ? input.value : input.textContent!;
      document.querySelector('footer')!.before(prompt);
      if (input instanceof HTMLTextAreaElement) input.value = '';
      else input.textContent = '';
    });
  }, id);
  const prompts = action === 'history' ? [] : existing ? ['just-sent-1', 'just-sent-2'] : ['just-sent-1'];
  for (const label of prompts) {
    await page.getByRole('textbox').fill(label);
    if (action.endsWith('Enter')) await page.getByRole('textbox').press('Enter');
    else await page.getByRole('button', { name: '发送' }).click();
    await expect(page.getByRole('option', { name: new RegExp(label + '$') })).toBeVisible();
  }
  const key = action === 'history' ? 'old-1' : 'just-sent-1';
  const first = page.locator('[data-message-id="' + key + '"]');
  await page.locator('#feed').evaluate(feed => { feed.scrollTop = feed.scrollHeight; });
  await expect(first).not.toBeInViewport();
  await page.getByRole('option', { name: new RegExp(key + '$') }).click();
  if (action === 'history') {
    await expect(page).toHaveURL(/messageId=old-1/);
    await expect(first).not.toBeInViewport();
    return;
  }
  await expect(first).toBeInViewport({ ratio: 1, timeout: 1200 });
  await expect(page.locator('.tm-rail-status')).toBeEmpty({ timeout: 1200 });
  expect(new URL(page.url()).searchParams.has('messageId')).toBe(false);
});

test('holds the first native landing while earlier content grows and the exact duplicate is replaced', async ({ page }) => {
  const last = await openTimeline(page, true);
  const feed = page.locator('#feed');
  const trace = await feed.evaluateHandle(el => {
    const state = { requests: 0, missing: 0, maxDrift: 0, frames: 0, changes: 0 };
    const target = () => el.querySelector<HTMLElement>('[data-chatgpt-search-message-ids="q23"]')!;
    const earlier = el.querySelector('section')!;
    let landed = false;
    function sample() {
      if (landed) {
        const box = target().getBoundingClientRect();
        state.maxDrift = Math.max(state.maxDrift, Math.abs(box.top - 68));
        if (!target().contains(document.elementFromPoint(box.left + box.width / 2, box.top + 8))) state.missing++;
        state.frames++;
      }
      requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
    window.addEventListener('popstate', () => {
      const address = new URL(location.href);
      if (address.searchParams.get('messageId') !== 'q23') return;
      state.requests++;
      el.scrollTop += target().getBoundingClientRect().top - 68;
      address.searchParams.delete('messageId');
      history.replaceState(history.state, '', address);
      landed = true;
      function grow() {
        earlier.style.height = (240 + ++state.changes * 750) + 'px';
        if (state.changes === 3) target().replaceWith(target().cloneNode(true));
        if (state.changes < 8) setTimeout(grow, 55);
      }
      setTimeout(grow, 24);
    });
    return state;
  });
  await last.click();
  await expect.poll(async () => (await trace.jsonValue()).changes).toBe(8);
  await page.waitForTimeout(150);
  const result = await trace.jsonValue();
  console.log('Native landing after unassisted layout shifts', result);
  expect(result.frames).toBeGreaterThan(5);
  expect(result).toMatchObject({ requests: 1, missing: 0 });
  expect(result.maxDrift).toBeLessThanOrEqual(2);
  await expect(page.locator('.tm-rail-status')).toBeEmpty();
});

test('stops correcting a legacy viewport when the host repeatedly restores a different passage', async ({ page }) => {
  const last = await openTimeline(page, false);
  const stats = await watchScroll(page);
  await last.click();
  await page.waitForTimeout(1150);
  const first = await stats.jsonValue();
  await page.waitForTimeout(650);
  const end = await stats.jsonValue();
  console.log('Legacy competing-scroll trace', first.returns, end.returns, end.crossings);
  expect(end.returns).toBeLessThanOrEqual(2);
  expect(end.crossings).toBe(first.crossings);
  expect(end.requests).toEqual([]);
});

test('uses the native route for an offscreen historical prompt revealed by a sliding virtual window', async ({ page }) => {
  await openTimeline(page, true);
  await page.locator('#feed').evaluate(feed => {
    feed.querySelector('[data-turn-key="q0"]')!.remove();
    const historical = document.createElement('p');
    historical.dataset.messageId = 'historic';
    historical.dataset.messageAuthorRole = 'user';
    historical.textContent = '已有的历史提问';
    feed.querySelector('footer')!.before(historical);
  });
  const option = page.getByRole('option', { name: /已有的历史提问$/ });
  const rail = page.getByRole('listbox', { name: '提问导航' });
  await expect(rail.getByRole('option').first()).toHaveAttribute('aria-setsize', '25');
  await rail.press('End');
  await expect(option).toHaveAttribute('href', /messageId=historic/);
  await option.click();
  await expect(page).toHaveURL(/messageId=historic/);
  await expect(page.locator('[data-message-id="historic"]')).not.toBeInViewport();
});

test('waits for the chosen duplicate to mount, preserves the draft and hands scrolling back after arrival', async ({ page }) => {
  const last = await openTimeline(page, true);
  await expect(last).toHaveAttribute('href', /[?&]messageId=q23(?:&|#|$)/u);
  await page.locator('#feed').evaluate(feed => {
    const draft = document.createElement('textarea');
    draft.value = '尚未发送';
    document.body.append(draft);
    const target = feed.querySelector('[data-chatgpt-search-message-ids="q23"]')!;
    const parent = target.parentElement!;
    target.remove();
    window.addEventListener('popstate', () => {
      const address = new URL(location.href);
      if (address.searchParams.get('messageId') !== 'q23') return;
      setTimeout(() => {
        parent.prepend(target);
        target.scrollIntoView({ block: 'start', behavior: 'instant' });
        address.searchParams.delete('messageId');
        history.replaceState(history.state, '', address);
      }, 850);
    });
  });
  await last.click();
  await expect(page.locator('.tm-rail-status')).toContainText('ChatGPT');
  const target = page.locator('[data-chatgpt-search-message-ids="q23"]');
  await expect(target).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.tm-rail-status')).toBeEmpty();
  await expect(page.locator('textarea')).toHaveValue('尚未发送');
  await page.mouse.move(180, 160);
  await page.mouse.wheel(0, -1200);
  await expect(target).not.toBeInViewport();
  const feed = page.locator('#feed');
  const manual = await feed.evaluate(el => el.scrollTop);
  await feed.locator('section').first().evaluate(el => { el.style.height = '6500px'; });
  await page.waitForTimeout(300);
  expect(await feed.evaluate(el => el.scrollTop)).toBe(manual);
});

test('does not replay a consumed message after the reader moves on and the virtual list reconnects', async ({ page }) => {
  const last = await openTimeline(page, true);
  const feed = page.locator('#feed');
  const entries = await feed.evaluate(el => {
    const target = el.querySelector('[data-chatgpt-search-message-ids="q23"]')!;
    const passage = el.querySelector<HTMLElement>('[data-turn-key="q23"] section')!;
    passage.style.height = '6000px';
    passage.id = 'passage';
    history.replaceState({ key: 'start', idx: 3, usr: { draft: '未发送' } }, '');
    let cached = history.state;
    const render = () => {
      if (cached.usr.chatGptSearchNavigation?.messageId === 'q23') target.scrollIntoView({ block: 'start' });
    };
    window.addEventListener('popstate', () => {
      const address = new URL(location.href);
      const messageId = address.searchParams.get('messageId');
      if (messageId === 'q23') {
        const token = { key: history.state.key, messageId };
        target.scrollIntoView({ block: 'start' });
        address.searchParams.delete('messageId');
        history.replaceState({ ...history.state, key: 'next', usr: { ...history.state.usr,
          other: 12, chatGptSearchNavigation: token } }, '', address);
      }
      // The router retains its own copy of the location between navigations.
      cached = history.state;
    });
    window.addEventListener('reconnect', render);
    return history.length;
  });
  await last.click();
  await expect(page.locator('[data-chatgpt-search-message-ids="q23"]')).toBeInViewport();
  await expect(page.locator('.tm-rail-status')).toBeEmpty();
  await page.mouse.move(230, 210);
  await page.mouse.wheel(0, 1900);
  const top = () => page.locator('#passage').evaluate(el => el.getBoundingClientRect().top);
  await expect.poll(top).toBeLessThan(-1500);
  const reading = await top();
  await page.evaluate(() => { window.dispatchEvent(new Event('reconnect')); });
  await page.waitForTimeout(150);
  expect(await top()).toBe(reading);
  expect(await page.evaluate(() => ({ state: history.state, length: history.length, query: location.search, hash: location.hash })))
    .toEqual({ state: { key: 'next', idx: 3, usr: { draft: '未发送', other: 12 } }, length: entries, query: '?keep=1', hash: '#kept' });

  // Starting and cancelling a second jump must not put the consumed token back.
  await page.getByRole('option', { name: '提问 23，继续', exact: true }).click();
  await expect(page).toHaveURL(/messageId=q22/);
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\?keep=1#kept$/);
  await page.evaluate(() => { window.dispatchEvent(new Event('reconnect')); });
  expect(await top()).toBe(reading);
  expect(await page.evaluate(() => history.state.usr)).toEqual({ draft: '未发送', other: 12 });
});

test('leaves an unrelated navigation for the same message intact', async ({ page }) => {
  const last = await openTimeline(page, true);
  await page.evaluate(() => {
    history.replaceState({ key: 'original' }, '');
    window.addEventListener('popstate', () => {
      const address = new URL(location.href);
      if (address.searchParams.get('messageId') !== 'q23') return;
      document.querySelector('[data-chatgpt-search-message-ids="q23"]')!.scrollIntoView();
      address.searchParams.delete('messageId');
      history.replaceState({ key: 'independent', usr: { chatGptSearchNavigation: { key: 'other', messageId: 'q23' } } }, '', address);
    });
  });
  await last.click();
  await expect(page.locator('[data-chatgpt-search-message-ids="q23"]')).toBeInViewport();
  await expect(page.locator('.tm-rail-status')).toBeEmpty();
  await page.waitForTimeout(150);
  expect(await page.evaluate(() => history.state.usr.chatGptSearchNavigation)).toEqual({ key: 'other', messageId: 'q23' });
});

test('does not chase the old question after a settled virtual window is recycled', async ({ page }) => {
  const last = await openTimeline(page, true);
  const feed = page.locator('#feed');
  await feed.evaluate(el => {
    const passage = el.querySelector<HTMLElement>('[data-turn-key="q23"] section')!;
    passage.style.height = '6000px';
    passage.id = 'passage';
    window.addEventListener('popstate', () => {
      const address = new URL(location.href);
      if (address.searchParams.get('messageId') !== 'q23') return;
      el.querySelector('[data-chatgpt-search-message-ids="q23"]')!.scrollIntoView();
      address.searchParams.delete('messageId');
      history.replaceState(history.state, '', address);
    });
  });
  await last.click();
  await expect(page.locator('[data-chatgpt-search-message-ids="q23"]')).toBeInViewport();
  await page.waitForTimeout(2350);
  const top = () => page.locator('#passage').evaluate(el => el.getBoundingClientRect().top);
  const reading = await top();
  await feed.evaluate(el => {
    // The visible passage does not move. Only the virtual prompt nodes above it are reassigned.
    const question = el.querySelector('[data-chatgpt-search-message-ids="q23"]')!;
    const copy = question.cloneNode(true);
    question.setAttribute('data-chatgpt-search-message-ids', 'new-id');
    el.querySelector('[data-chatgpt-search-message-ids="q3"]')!.replaceWith(copy);
  });
  await page.waitForTimeout(250);
  expect(await top()).toBe(reading);
  expect(await page.evaluate(() => document.elementFromPoint(230, 210)?.id)).toBe('passage');
});

test('does not fight repeated small host corrections around a mounted target', async ({ page }) => {
  const last = await openTimeline(page, true);
  const trace = await page.locator('#feed').evaluateHandle(feed => {
    const state = { nudges: 0, moves: 0 };
    const earlier = feed.querySelector('section')!;
    const target = feed.querySelector('[data-chatgpt-search-message-ids="q23"]')!;
    window.addEventListener('popstate', () => {
      const url = new URL(location.href);
      if (url.searchParams.get('messageId') !== 'q23') return;
      target.scrollIntoView({ block: 'center' });
      url.searchParams.delete('messageId');
      history.replaceState(history.state, '', url);
      const landed = feed.scrollTop;
      const timer = setInterval(() => {
        if (feed.scrollTop > landed - 10) state.moves++;
        earlier.style.height = ++state.nudges % 2 ? '243px' : '240px';
        feed.scrollTop = landed - 56;
        if (state.nudges === 10) clearInterval(timer);
      }, 80);
    });
    return state;
  });
  await last.click();
  await expect.poll(async () => (await trace.jsonValue()).nudges).toBe(10);
  expect((await trace.jsonValue()).moves).toBeLessThanOrEqual(2);
  await expect(page.locator('[data-chatgpt-search-message-ids="q23"]')).toBeInViewport({ ratio: 1 });
});

test('a new selection withdraws the previous route and a real wheel cancels the remaining request', async ({ page }) => {
  const last = await openTimeline(page, true);
  const feed = page.locator('#feed');
  await last.click();
  await expect(page).toHaveURL(/messageId=q23/u);
  const rail = page.getByRole('listbox', { name: '提问导航' });
  await rail.getByRole('option', { name: '提问 23，继续', exact: true }).click();
  await expect(page).toHaveURL(/messageId=q22/u);
  await page.mouse.move(180, 160);
  await page.mouse.wheel(0, 440);
  await expect(page).toHaveURL(/\?keep=1#kept$/u);
  await expect.poll(() => feed.evaluate(el => el.scrollTop)).toBeGreaterThan(150);
  await expect(page.locator('.tm-rail-status')).toBeEmpty();
});

test('a late scroll from the superseded request cannot displace the last click', async ({ page }) => {
  const last = await openTimeline(page, true);
  const trace = await page.locator('#feed').evaluateHandle(feed => {
    const state = { requests: [] as string[], lost: 0, finished: false };
    let previous: HTMLElement | undefined;
    window.addEventListener('popstate', () => {
      const address = new URL(location.href);
      const key = address.searchParams.get('messageId');
      if (!key) return;
      state.requests.push(key);
      const target = feed.querySelector<HTMLElement>('[data-chatgpt-search-message-ids="' + key + '"]')!;
      if (!previous) { previous = target; return; }
      target.scrollIntoView({ block: 'center' });
      address.searchParams.delete('messageId');
      history.replaceState(history.state, '', address);
      function sample() {
        const box = target.getBoundingClientRect();
        if (!target.contains(document.elementFromPoint(box.left + box.width / 2, box.top + 8))) state.lost++;
        if (!state.finished) requestAnimationFrame(sample);
      }
      requestAnimationFrame(sample);
      setTimeout(() => {
        previous!.scrollIntoView({ block: 'start' });
        setTimeout(() => { state.finished = true; }, 250);
      }, 360);
    });
    return state;
  });
  await last.click();
  await expect(page).toHaveURL(/messageId=q23/u);
  await page.getByRole('option', { name: '提问 12，继续', exact: true }).click();
  await expect.poll(async () => (await trace.jsonValue()).finished).toBe(true);
  expect(await trace.jsonValue()).toEqual({ requests: ['q23', 'q11'], lost: 0, finished: true });
  await expect(page.locator('[data-chatgpt-search-message-ids="q11"]')).toBeInViewport({ ratio: 1 });
});

test('exposes the exact native permalink and leaves a modified click to the browser', async ({ page }) => {
  const last = await openTimeline(page, true);
  const href = await last.getAttribute('href');
  expect(new URL(href!).searchParams.get('messageId')).toBe('q23');
  await page.evaluate(() => {
    // Document bubbling runs after the extension's actual click handler. Capture Chromium's
    // default action here so a modifier click never sends the synthetic chat URL to ChatGPT.
    document.addEventListener('click', event => {
      const link = event.composedPath().find((node): node is HTMLAnchorElement => node instanceof HTMLAnchorElement);
      if (event.isTrusted && (event.ctrlKey || event.metaKey) && link && !event.defaultPrevented) {
        document.body.dataset.browserLink = link.href;
      }
      event.preventDefault();
    }, { once: true });
  });
  await last.click({ modifiers: ['ControlOrMeta'] });
  await expect(page.locator('body')).toHaveAttribute('data-browser-link', href!);
  await expect(page).toHaveURL(/\?keep=1#kept$/u);
  expect(await page.locator('#feed').evaluate(el => el.scrollTop)).toBe(0);
});

test('verifies the exact duplicate heading after the host finishes positioning its message', async ({ page }) => {
  const id = conversationId();
  await openConversation(page, id);
  const headings = await openHeadings(page);
  await page.locator('#feed').evaluate((feed, id) => {
    feed.dataset.threadFindTarget = 'conversation';
    feed.dataset.chatgptConversationSelectionTarget = id;
    window.addEventListener('popstate', () => {
      const address = new URL(location.href);
      if (address.searchParams.get('messageId') !== 'a1') return;
      const answer = feed.querySelector('[data-message-id="a1"]')!;
      answer.scrollIntoView({ block: 'start' });
      address.searchParams.delete('messageId');
      history.replaceState(history.state, '', address);
    });
  }, id);
  await headings.last().click();
  await expect(page.locator('#feed h3')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('#feed h2')).not.toBeInViewport();
});

test('only confirms a tall message once its beginning is on screen', async ({ page }) => {
  const last = await openTimeline(page, true);
  const target = page.locator('[data-chatgpt-search-message-ids="q23"]');
  await target.evaluate(box => {
    (box as HTMLElement).style.height = '8000px';
    window.addEventListener('popstate', () => {
      const address = new URL(location.href);
      if (address.searchParams.get('messageId') !== 'q23') return;
      box.scrollIntoView({ block: 'center' });
      address.searchParams.delete('messageId');
      history.replaceState(history.state, '', address);
    });
  });
  await last.click();
  await expect(page.locator('.tm-rail-status')).toContainText('ChatGPT');
  expect(await target.evaluate(el => el.getBoundingClientRect().top)).toBeLessThan(-1000);
  await target.evaluate(el => el.scrollIntoView({ block: 'start' }));
  await expect(page.locator('.tm-rail-status')).toBeEmpty();
  expect(await target.evaluate(el => el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(0);
});

for (const action of ['ignored', 'consumed without scrolling', 'covered by a fixed header']) {
  test('recovers the exact offscreen prompt when the native jump is ' + action, async ({ page }) => {
    const last = await openTimeline(page, true);
    const target = page.locator('[data-chatgpt-search-message-ids="q23"]');
    const path = await target.evaluateHandle((box, action) => {
      document.body.insertAdjacentHTML('beforeend', '<header style="position:fixed;inset:0 0 auto;height:60px;background:white"></header>');
      const feed = document.getElementById('feed')!;
      const positions = [feed.scrollTop];
      function sample() {
        if (positions.at(-1) !== feed.scrollTop) positions.push(feed.scrollTop);
        requestAnimationFrame(sample);
      }
      requestAnimationFrame(sample);
      window.addEventListener('popstate', () => {
        const url = new URL(location.href);
        if (url.searchParams.get('messageId') !== 'q23') return;
        document.body.dataset.count = String(Number(document.body.dataset.count ?? 0) + 1);
        if (action === 'ignored') return;
        setTimeout(() => {
          if (action === 'covered by a fixed header') box.scrollIntoView({ block: 'start' });
          url.searchParams.delete('messageId');
          history.replaceState(history.state, '', url);
        }, 135);
      });
      return positions;
    }, action);
    await last.click();
    await expect.poll(() => target.evaluate(el => {
      const { x, y, width } = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(x + width / 2, y + 8));
    }), { timeout: 5500 }).toBe(true);
    await expect(page).toHaveURL(/\?keep=1#kept$/u);
    await expect(page.locator('body')).toHaveAttribute('data-count', '1');
    await expect(page.locator('.tm-rail-status')).toBeEmpty();
    expect(await path.jsonValue()).toHaveLength(2);
  });
}

test('a failed native jump to an unmounted ID does not strand the reader at the first turn', async ({ page }) => {
  const last = await openTimeline(page, true);
  const feed = page.locator('#feed');
  await feed.evaluate(el => {
    el.firstElementChild!.innerHTML = '<div style="height:10000px"></div>';
    el.scrollTop = 3950;
    el.addEventListener('scroll', () => { if (el.scrollTop === 0) el.dataset.jumped = 'true'; });
    window.addEventListener('popstate', () => {
      if (location.search.includes('messageId=q23')) el.scrollTop = 0;
    });
  });
  await last.click();
  await expect(page.getByRole('link', { name: '在新标签页打开这条消息' })).toBeVisible({ timeout: 8500 });
  expect(await feed.evaluate(el => el.scrollTop)).toBe(3950);
  expect(await feed.getAttribute('data-jumped')).toBeNull();
  await expect(page).toHaveURL(/\?keep=1#kept$/u);
});

test('keeps the exact permalink and avoids blind scrolls or reloads when no usable anchor remains', async ({ page }) => {
  const last = await openTimeline(page, true);
  const href = await last.getAttribute('href');
  // No mounted message, shell or known neighbor is available to recover this jump.
  await page.locator('[data-thread-find-target]').evaluate(el => {
    el.innerHTML = '<div style="height:10000px"></div>';
  });
  await last.click();
  await expect(page).toHaveURL(/messageId=q23/u);
  const link = page.getByRole('link', { name: '在新标签页打开这条消息' });
  await expect(link).toBeVisible({ timeout: 18_000 });
  await expect(link).toHaveAttribute('href', href!);
  await expect(page).toHaveURL(/\?keep=1#kept$/u);
  expect(await page.locator('#feed').evaluate(el => el.scrollTop)).toBe(0);
});
