import { addMessageLink } from '../../../ui/message-link';
import { DEFAULT_SETTINGS, type ConversationIndex, type IndexStatus, type MessageRef, type MessageRole,
  type MountPanel, type TurnMapSettings } from '../../../shared';
import { BookmarksView, savedTargets } from '../bookmarks';
import { buildOutline, filterOutline, messageTarget, outlineList, targetKey, type OutlineControls } from '../toc/outline';
import { TocPosition } from '../toc/position';
import { button, element, errorMessage, roleLabel, type RunWrite } from './dom';
import { drawer, replaceBody, tabOrder, type Tab } from './drawer';
import { highlightedExcerpt, PanelSearch } from './search';
import { TopicsView } from './topics';

const mounts = new WeakMap<ShadowRoot, AbortController>();

export const mountPanel: MountPanel = (root, conversationId, services, parentSignal) => {
  if (parentSignal.aborted) return;
  mounts.get(root)?.abort();
  const life = new AbortController();
  mounts.set(root, life);
  const { signal } = life;
  const stop = () => life.abort();
  parentSignal.addEventListener('abort', stop, { once: true });
  const doc = root.ownerDocument;
  const ui = drawer(root);
  const position = new TocPosition(doc, conversationId);
  const queries = { search: '', toc: '' };
  const foldedMatches = new Set<string>();
  const roles: Record<'search' | 'toc', MessageRole | undefined> = { search: undefined, toc: undefined };
  let globalRole = DEFAULT_SETTINGS.messageRole;
  let searchButtonVisible = DEFAULT_SETTINGS.searchButtonVisible;
  let focusBeforeOpen: HTMLElement | null = null;
  let tab: Tab = 'search';
  let index: ConversationIndex | null = null;
  let received = false;
  let indexError = '';
  let readingError = '';
  let outline = buildOutline([]);
  let outlineDirty = false;
  let saved = savedTargets(null);
  let keys = new Set<string>();
  let reading: string | null = null;
  let revealedReading: string | null = null;
  let busy = false;
  let jump: AbortController | undefined;
  let backfill: AbortController | undefined;
  let progress: IndexStatus | null = null;
  let restoreToc = false;
  let filterScroll = 0;
  const search = new PanelSearch(conversationId, services.search, render);
  const exportButton = services.openOptions
    ? button(doc, '导出', '导出搜索结果', () => void openFeature('export'), 'tm-head-action') : null;
  if (exportButton) {
    exportButton.hidden = true;
    ui.close.before(exportButton, button(doc, '设置', '插件设置', () => void openFeature('settings'), 'tm-head-action'));
  }

  async function openFeature(section: 'settings' | 'export') {
    if (!services.openOptions || signal.aborted) return;
    const role = effectiveRole('search');
    const context = section === 'export' ? { conversationId, query: queries.search, ...(role && { role }) } : { conversationId };
    const from = tab;
    ui.notice.textContent = '';
    let error = '';
    try {
      const result = await services.openOptions(section, context);
      if (!result.ok) error = errorMessage(result.error);
    } catch {
      error = section === 'export' ? '无法打开导出页面。' : '无法打开插件设置。';
    }
    if (error && !signal.aborted && !ui.panel.hidden && tab === from) ui.notice.textContent = error;
  }

  const write: RunWrite = async (operation, committed) => {
    if (busy || signal.aborted) return;
    busy = true;
    ui.notice.textContent = '';
    render();
    try {
      const result = await operation();
      if (signal.aborted) return;
      if (result.ok) {
        committed?.();
        ui.notice.textContent = '已保存。';
      } else ui.notice.textContent = errorMessage(result.error);
    } catch {
      if (!signal.aborted) ui.notice.textContent = '写入未获确认，请查看最新索引后重试。';
    } finally {
      busy = false;
      if (!signal.aborted) render();
    }
  };
  const bookmarks = new BookmarksView(doc, services.repository, signal, render, write);
  const topics = new TopicsView(doc, services.repository, signal, render, write);

  function effectiveRole(mode: 'search' | 'toc') {
    return globalRole === 'all' ? roles[mode] : globalRole;
  }

  function showRole(mode: 'search' | 'toc') {
    ui.role.value = effectiveRole(mode) ?? '';
    ui.role.disabled = globalRole !== 'all';
    ui.role.title = ui.role.disabled ? '由插件设置中的显示消息选项决定' : '';
  }

  function filtering() { return Boolean(effectiveRole('toc') || queries.toc.trim()); }

  function prepareOutline() {
    if (!outlineDirty) return;
    outline = buildOutline(index?.items ?? []);
    outlineDirty = false;
  }

  function remember() {
    if (tab !== 'toc' || ui.panel.hidden || !index) return;
    if (filtering()) filterScroll = ui.body.scrollTop;
    else position.top = ui.body.scrollTop;
    position.save();
  }

  function openAncestors() {
    if (!reading || reading === revealedReading) return false;
    prepareOutline();
    const node = outline.byKey.get(reading);
    if (!node) return false;
    revealedReading = reading;
    let parent = node.parent;
    let changed = false;
    while (parent) {
      if (!position.expanded.has(parent.key)) { position.expanded.add(parent.key); changed = true; }
      parent = parent.parent;
    }
    return changed;
  }

  async function locate(target: MessageRef) {
    if (target.conversationId !== conversationId || (target.headingId && !services.navigation.supportsHeadingTargets)) return;
    jump?.abort();
    const request = jump = new AbortController();
    ui.notice.textContent = '';
    try {
      const result = await services.navigation.locate(messageTarget(target), AbortSignal.any([request.signal, signal]));
      if (request.signal.aborted || signal.aborted) return;
      // Closing the narrow drawer after success must leave the verified reading position active.
      jump = undefined;
      if (!result.ok) {
        ui.notice.textContent = errorMessage(result.error);
        const href = result.error.code !== 'ABORTED' && services.navigation.messageLink?.(target);
        if (href) addMessageLink(ui.notice, href);
      }
      else if (doc.defaultView?.matchMedia('(max-width: 480px)').matches) close(true);
    } catch { if (!request.signal.aborted) ui.notice.textContent = '定位服务暂时不可用。'; }
  }

  function controls(): OutlineControls {
    return {
      isExpanded: node => position.expanded.has(node.key), readingKey: reading, saved: keys,
      headingJumps: Boolean(services.navigation.supportsHeadingTargets),
      headingBookmarks: Boolean(services.repository.putBookmarkDetails), busy,
      toggle(node) {
        if (position.expanded.has(node.key)) position.expanded.delete(node.key); else position.expanded.add(node.key);
        render();
        remember();
      },
      locate,
      bookmark(node) {
        if (keys.has(node.key)) write(() => services.repository.removeBookmark(node.target, signal));
        else if (services.repository.putBookmarkDetails) {
          write(() => services.repository.putBookmarkDetails!(node.target, { note: '' }, signal));
        } else if (!node.target.headingId) write(() => services.repository.putBookmark(node.target, '', signal));
      },
    };
  }

  function searchBody(fragment: DocumentFragment) {
    if (!queries.search.trim()) {
      fragment.append(element(doc, 'p', 'tm-empty', '输入关键词搜索已收录的消息。'));
      return;
    }
    const result = search.page;
    if (result) {
      if (index?.revision === result.revision && result.hits.some(hit => hit.ordinal === undefined)) prepareOutline();
      const list = element(doc, 'ol');
      for (const hit of result.hits) {
        if (hit.conversationId !== conversationId) continue;
        const key = targetKey(hit);
        const ordinal = hit.ordinal ?? (index?.revision === result.revision ? outline.byKey.get(key)?.ordinal : undefined);
        const summary = roleLabel(hit.role) + (ordinal === undefined ? '' : ' · 第 ' + ordinal + ' 条');
        const li = element(doc, 'li');
        const jumpToHit = button(doc, '', '定位到搜索结果 ' + summary, () => locate(hit), 'tm-result');
        jumpToHit.disabled = Boolean(hit.headingId && !services.navigation.supportsHeadingTargets);
        jumpToHit.dataset.focus = 'hit' + key;
        jumpToHit.append(element(doc, 'span', 'tm-meta', summary), highlightedExcerpt(doc, hit));
        li.append(jumpToHit);
        list.append(li);
      }
      fragment.append(list);
      if (!result.hits.length) fragment.append(element(doc, 'p', 'tm-empty', '已收录的消息中没有匹配结果。'));
      if (result.nextCursor && !search.busy && !search.error) {
        fragment.append(button(doc, '更多结果', '加载更多搜索结果', () => search.more()));
      }
    }
    if (search.busy) fragment.append(element(doc, 'p', 'tm-empty', '正在搜索…'));
    if (search.error) fragment.append(element(doc, 'p', 'tm-empty', search.error),
      button(doc, '重新搜索', '重新搜索', () => search.start(queries.search, effectiveRole('search'), 0)));
  }

  function render() {
    if (signal.aborted || ui.panel.hidden) return;
    if (exportButton) exportButton.hidden = tab !== 'search' || !queries.search.trim();
    const fragment = doc.createDocumentFragment();
    if (indexError) fragment.append(element(doc, 'p', 'tm-empty', indexError));
    if (readingError && tab === 'toc') fragment.append(element(doc, 'p', 'tm-empty', readingError));
    if (tab === 'search') searchBody(fragment);
    else if (tab === 'toc') {
      prepareOutline();
      const nodes = filterOutline(outline.roots, queries.toc, effectiveRole('toc'));
      if (nodes.length) {
        const actions = controls();
        fragment.append(outlineList(doc, nodes, !queries.toc.trim() ? actions : {
          ...actions, isExpanded: node => !foldedMatches.has(node.key), toggle: node => {
            if (foldedMatches.has(node.key)) foldedMatches.delete(node.key); else foldedMatches.add(node.key);
            render();
          },
        }));
      }
      else if (!indexError) fragment.append(element(doc, 'p', 'tm-empty', !received ? '正在读取索引…'
        : filtering() ? '没有匹配的目录项。' : '尚无已收录的消息。'));
    } else if (tab === 'bookmarks') {
      prepareOutline();
      const role = globalRole === 'all' ? undefined : globalRole;
      const current = reading ? outline.byKey.get(reading) : undefined;
      if (current && (!role || current.role === role) && (!current.heading || services.repository.putBookmarkDetails)) {
        const verb = keys.has(current.key) ? '取消收藏当前节点' : '收藏当前节点';
        const saveCurrent = button(doc, verb, verb + ' ' + current.label, () => controls().bookmark(current));
        saveCurrent.disabled = busy;
        fragment.append(saveCurrent);
      } else if (!saved.length) {
        fragment.append(button(doc, '从目录收藏', '从目录选择要收藏的节点', () => {
          select('toc'); ui.input.focus({ preventScroll: true });
        }));
      }
      fragment.append(bookmarks.render(saved, outline.byKey, locate, Boolean(services.navigation.supportsHeadingTargets), busy, role));
    } else fragment.append(topics.render(index, controls(), globalRole === 'all' ? undefined : globalRole));
    replaceBody(root, ui.body, fragment);
    if (tab === 'toc' && restoreToc && index?.items.length) {
      ui.body.scrollTop = filtering() ? filterScroll : position.top;
      restoreToc = false;
    }
    renderHistory();
  }

  function renderHistory() {
    ui.history.replaceChildren();
    if (!index || (index.historyStartReached && !backfill)) return;
    const label = backfill ? '已尝试 ' + (progress?.steps ?? 0) + ' 步' : '历史尚未补全';
    ui.history.append('已收录 ' + index.messageCount + ' 条 · ' + label + ' ',
      button(doc, backfill ? '取消' : '补全历史', backfill ? '取消历史补全' : '补全历史',
        () => { if (backfill) backfill.abort(); else void loadHistory(); }));
  }

  async function loadHistory() {
    if (backfill || signal.aborted) return;
    const request = backfill = new AbortController();
    progress = null;
    ui.notice.textContent = '';
    renderHistory();
    try {
      for await (const event of services.navigation.backfill({ conversationId, maxSteps: 20 }, request.signal)) {
        if (signal.aborted || event.conversationId !== conversationId) break;
        progress = event;
        if (event.phase === 'failed') ui.notice.textContent = errorMessage(event.error);
        if (event.phase === 'partial') ui.notice.textContent = event.reason === 'stalled' ? '暂无更早的可加载内容。' : '已达到本次补全步数。';
        if (event.phase === 'cancelled') ui.notice.textContent = '已取消历史补全。';
        renderHistory();
      }
    } catch { if (!signal.aborted) ui.notice.textContent = '历史补全暂时不可用。'; }
    finally { backfill = undefined; if (!signal.aborted) renderHistory(); }
  }

  function select(next: Tab) {
    remember();
    jump?.abort();
    search.stop();
    tab = next;
    ui.body.scrollTop = 0;
    ui.notice.textContent = '';
    for (const [name, control] of ui.buttons) {
      control.tabIndex = name === tab ? 0 : -1;
      control.setAttribute('aria-selected', String(name === tab));
    }
    ui.body.setAttribute('aria-labelledby', ui.buttons.get(tab)!.id);
    ui.tools.hidden = tab !== 'search' && tab !== 'toc';
    if (tab === 'search' || tab === 'toc') {
      ui.input.value = queries[tab];
      ui.input.placeholder = tab === 'search' ? '搜索对话' : '筛选目录';
      ui.input.setAttribute('aria-label', ui.input.placeholder);
      showRole(tab);
    }
    if (tab === 'toc') { restoreToc = true; openAncestors(); }
    if (tab === 'search') search.start(queries.search, effectiveRole('search'));
    else render();
  }

  function close(focus: boolean) {
    remember();
    jump?.abort();
    search.stop();
    ui.panel.hidden = true;
    ui.launcher.hidden = !searchButtonVisible;
    ui.launcher.setAttribute('aria-expanded', 'false');
    if (focus && !ui.launcher.hidden) ui.launcher.focus({ preventScroll: true });
    else if (focus && focusBeforeOpen?.isConnected && focusBeforeOpen.checkVisibility({ visibilityProperty: true })) {
      focusBeforeOpen.focus({ preventScroll: true });
    }
    focusBeforeOpen = null;
  }

  function open(next: Tab) {
    if (signal.aborted) return;
    // Select while hidden so an empty or hidden scroll box cannot overwrite its saved position.
    if (ui.panel.hidden || tab !== next) select(next);
    if (ui.panel.hidden) {
      const active = root.activeElement ?? doc.activeElement;
      focusBeforeOpen = active instanceof HTMLElement && active !== ui.launcher ? active : null;
      ui.panel.hidden = false;
      ui.launcher.hidden = true;
      ui.launcher.setAttribute('aria-expanded', 'true');
      render();
    }
    (ui.tools.hidden ? ui.buttons.get(tab)! : ui.input).focus({ preventScroll: true });
  }
  ui.launcher.onclick = () => open(tab);
  ui.close.onclick = () => close(true);
  ui.panel.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.isComposing) {
      event.preventDefault(); event.stopPropagation(); close(true);
    }
  });
  for (const [name, control] of ui.buttons) {
    control.onclick = () => { if (tab !== name) select(name); };
    control.onkeydown = event => {
      const i = tabOrder.indexOf(name);
      const dest = { ArrowRight: (i + 1) % 4, ArrowLeft: (i + 3) % 4, Home: 0, End: 3 }[event.key];
      if (dest === undefined) return;
      event.preventDefault();
      const next = tabOrder[dest]!;
      select(next);
      ui.buttons.get(next)!.focus();
    };
  }
  function applyFilters() {
    if (tab !== 'search' && tab !== 'toc') return;
    remember();
    queries[tab] = ui.input.value;
    if (globalRole === 'all') roles[tab] = ui.role.value === 'user' || ui.role.value === 'assistant' ? ui.role.value : undefined;
    ui.body.scrollTop = 0;
    if (tab === 'search') search.start(queries.search, effectiveRole('search'));
    else { foldedMatches.clear(); filterScroll = 0; restoreToc = !filtering(); render(); }
  }
  ui.input.oninput = event => { if (!(event instanceof InputEvent && event.isComposing)) applyFilters(); };
  ui.input.addEventListener('compositionend', applyFilters);
  ui.role.onchange = applyFilters;
  doc.addEventListener('pointerdown', event => {
    if (!ui.panel.hidden && !event.composedPath().includes(ui.layer)) close(false);
  }, { capture: true, signal });
  doc.defaultView?.addEventListener('pagehide', remember, { signal });
  signal.addEventListener('abort', () => {
    remember();
    search.stop();
    jump?.abort();
    backfill?.abort();
    ui.layer.remove();
    parentSignal.removeEventListener('abort', stop);
    mounts.delete(root);
  }, { once: true });

  async function watchIndex() {
    try {
      for await (const result of services.repository.watchIndex(conversationId, signal)) {
        if (signal.aborted) break;
        if (!result.ok) { indexError = errorMessage(result.error); render(); break; }
        const next = result.value;
        if (next && (next.conversationId !== conversationId || (index && next.revision <= index.revision))) continue;
        const revisionChanged = received && index?.revision !== next?.revision;
        received = true;
        index = next;
        outlineDirty = true;
        saved = savedTargets(index);
        keys = new Set(saved.map(targetKey));
        if (tab === 'toc' && !ui.panel.hidden) openAncestors();
        if (!ui.panel.hidden && tab === 'search' && queries.search.trim() &&
            (revisionChanged || (search.page && search.page.revision !== next?.revision))) {
          search.start(queries.search, effectiveRole('search'));
        } else render();
      }
    } catch { if (!signal.aborted) { indexError = '索引服务暂时不可用。'; render(); } }
  }
  async function watchReading() {
    if (!services.navigation.watchReading) return;
    try {
      for await (const result of services.navigation.watchReading(conversationId, signal)) {
        if (signal.aborted) break;
        if (!result.ok) { reading = null; readingError = errorMessage(result.error); render(); break; }
        if (result.value && result.value.conversationId !== conversationId) continue;
        const key = result.value ? targetKey(result.value) : null;
        if (key === reading) continue;
        reading = key;
        revealedReading = null;
        if (ui.panel.hidden) continue;
        if (tab === 'bookmarks' || (tab === 'toc' && openAncestors())) render();
        for (const control of ui.body.querySelectorAll<HTMLElement>('[data-target]')) {
          if (control.dataset.target !== reading) { control.removeAttribute('aria-current'); continue; }
          control.setAttribute('aria-current', 'location');
          if (tab === 'toc') {
            const row = control.getBoundingClientRect();
            const view = ui.body.getBoundingClientRect();
            if (row.top < view.top) ui.body.scrollTop += row.top - view.top;
            else if (row.bottom > view.bottom) ui.body.scrollTop += row.bottom - view.bottom;
          }
        }
      }
    } catch { if (!signal.aborted) { reading = null; readingError = '阅读位置暂时不可用。'; render(); } }
  }
  function setPreferences(settings: TurnMapSettings) {
    if (signal.aborted) return;
    ui.layer.dataset.theme = settings.theme;
    ui.layer.dataset.side = settings.side;
    searchButtonVisible = settings.searchButtonVisible ?? DEFAULT_SETTINGS.searchButtonVisible;
    ui.launcher.hidden = !searchButtonVisible || !ui.panel.hidden;
    if (globalRole === settings.messageRole) return;
    remember();
    globalRole = settings.messageRole;
    if (ui.panel.hidden) return;
    if (tab === 'search' || tab === 'toc') showRole(tab);
    if (tab === 'search') {
      search.start(queries.search, effectiveRole('search'));
      return;
    }
    if (tab === 'toc') {
      foldedMatches.clear();
      filterScroll = 0;
      restoreToc = true;
    }
    render();
  }
  setPreferences(DEFAULT_SETTINGS);
  void watchIndex();
  void watchReading();
  return { setPreferences, openSearch: () => open('search') };
};
