import type { ConversationId, MessageId, NavigationItem, NavigationService, MessageRepository } from '../../../shared';
import { createPreview } from '../preview';
import { railStyles } from './styles';
import { TickList } from './tick-list';

export interface RailPreferences {
  readonly side: 'left' | 'right';
  readonly hidden: boolean;
  readonly theme: 'auto' | 'light' | 'dark';
}

type RailServices = {
  readonly repository: Pick<MessageRepository, 'watchIndex'>;
  readonly navigation: Pick<NavigationService, 'locate' | 'watchReading'>;
};

export interface RailOptions extends Partial<RailPreferences> {
  readonly onPreferencesChange?: (preferences: RailPreferences) => void;
}

let nextRail = 0;

export function mountRail(
  root: ShadowRoot, conversationId: ConversationId, services: RailServices, signal: AbortSignal,
  options: RailOptions = {},
) {
  const doc = root.ownerDocument;
  const win = doc.defaultView!;
  const prefix = 'tm-rail-' + ++nextRail;
  const layer = doc.createElement('div');
  layer.className = 'tm-rail-layer';
  const style = doc.createElement('style');
  style.textContent = railStyles;
  const nav = doc.createElement('nav');
  nav.className = 'tm-rail-nav';
  nav.setAttribute('aria-label', '对话提问');
  const list = new TickList(doc, prefix);
  const preview = createPreview(doc, prefix + '-preview');
  const status = doc.createElement('div');
  status.className = 'tm-rail-status';
  status.setAttribute('role', 'status');
  const tools = doc.createElement('div');
  tools.className = 'tm-rail-tools';

  function button(label: string, text: string) {
    const node = doc.createElement('button');
    node.type = 'button';
    node.setAttribute('aria-label', label);
    node.title = label;
    node.textContent = text;
    return node;
  }
  const sideButton = button('移到左侧', '↔');
  const hideButton = button('隐藏提问刻度', '−');
  const restore = button('显示提问刻度', '');
  restore.className = 'tm-rail-restore';
  tools.append(sideButton, hideButton);
  nav.append(list.element, tools, restore);
  layer.append(style, nav, preview.element, status);

  let prefs: RailPreferences = { side: options.side ?? 'right', hidden: options.hidden ?? false, theme: options.theme ?? 'auto' };
  let active: MessageId | null = null;
  let readingId: MessageId | null = null;
  const promptForMessage = new Map<MessageId, MessageId>();
  let cursor: MessageId | null = null;
  let previewId: MessageId | null = null;
  let describedRow: Element | undefined;
  let previewTimer = 0;
  let statusTimer = 0;
  let frame = 0;
  let revision = 0;
  let pending: AbortController | null = null;

  function hidePreview() {
    win.clearTimeout(previewTimer);
    previewId = null;
    preview.element.hidden = true;
    describedRow?.removeAttribute('aria-describedby');
    describedRow = undefined;
  }

  function placePreview() {
    if (previewId === null) return;
    const row = list.rowFor(previewId);
    const box = row?.getBoundingClientRect();
    const view = list.element.getBoundingClientRect();
    if (!row || !box || box.bottom <= view.top || box.top >= view.bottom || prefs.hidden) {
      hidePreview();
      return;
    }
    if (describedRow !== row) {
      describedRow?.removeAttribute('aria-describedby');
      row.setAttribute('aria-describedby', preview.element.id);
      describedRow = row;
    }
    preview.place(box, prefs.side);
  }

  function showPreview(item: NavigationItem) {
    win.clearTimeout(previewTimer);
    previewId = item.messageId;
    preview.show(item, list.indexOf(item.messageId) + 1, list.items.length);
    placePreview();
  }

  function render() {
    list.render(active, cursor);
    placePreview();
  }

  function scheduleRender() {
    if (!signal.aborted && !frame) frame = win.requestAnimationFrame(() => { frame = 0; render(); });
  }

  function followReading() {
    const id = readingId === null ? null : promptForMessage.get(readingId) ?? null;
    if (id === active) return false;
    active = id;
    if (id !== null && cursor !== null && cursor !== id && list.element.matches(':focus-visible')) {
      cursor = id;
      hidePreview();
    }
    list.ensureVisible(id);
    return true;
  }

  function updateChrome() {
    layer.dataset.side = prefs.side;
    layer.dataset.theme = prefs.theme;
    nav.hidden = list.items.length === 0;
    list.element.hidden = tools.hidden = prefs.hidden;
    restore.hidden = !prefs.hidden;
    const label = prefs.side === 'right' ? '移到左侧' : '移到右侧';
    sideButton.setAttribute('aria-label', label);
    sideButton.title = label;
  }

  function setPreferences(patch: Partial<RailPreferences>) {
    if (signal.aborted) return;
    prefs = { ...prefs, ...patch };
    updateChrome();
    hidePreview();
    list.ensureVisible(active);
    render();
  }

  function announce(message: string) {
    hidePreview();
    status.textContent = message;
    win.clearTimeout(statusTimer);
    statusTimer = win.setTimeout(() => { status.textContent = ''; }, 3500);
  }

  async function locate(item: NavigationItem) {
    pending?.abort();
    const operation = new AbortController();
    pending = operation;
    hidePreview();
    status.textContent = '';
    try {
      const result = await services.navigation.locate({ conversationId, messageId: item.messageId }, operation.signal);
      if (operation.signal.aborted || signal.aborted || list.indexOf(item.messageId) < 0) return;
      if (!result.ok && result.error.code !== 'ABORTED') {
        announce(result.error.code === 'NOT_RENDERED' ? '此提问尚未显示在对话中' : '暂时无法定位此提问');
      }
    } catch {
      if (!operation.signal.aborted && !signal.aborted) announce('暂时无法定位此提问');
    } finally {
      if (pending === operation) pending = null;
    }
  }

  function moveCursor(index: number) {
    const item = list.items[Math.max(0, Math.min(list.items.length - 1, index))];
    if (!item) return;
    cursor = item.messageId;
    list.ensureVisible(cursor);
    render();
    showPreview(item);
  }

  list.element.addEventListener('keydown', (event) => {
    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.isComposing) return;
    const index = Math.max(0, list.indexOf(cursor ?? active));
    switch (event.key) {
      case 'ArrowDown': moveCursor(index + 1); break;
      case 'ArrowUp': moveCursor(index - 1); break;
      case 'PageDown': moveCursor(index + list.pageSize); break;
      case 'PageUp': moveCursor(index - list.pageSize); break;
      case 'Home': moveCursor(0); break;
      case 'End': moveCursor(list.items.length - 1); break;
      case 'Enter':
      case ' ': {
        const item = list.items[index];
        if (item && !event.repeat) void locate(item);
        break;
      }
      case 'Escape': hidePreview(); break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
  }, { signal });

  list.element.addEventListener('focus', () => {
    if (list.element.matches(':focus-visible')) moveCursor(Math.max(0, list.indexOf(active)));
  }, { signal });
  list.element.addEventListener('blur', () => { cursor = null; hidePreview(); render(); }, { signal });
  list.element.addEventListener('click', (event) => {
    const item = list.itemFrom(event.target);
    if (item) {
      cursor = item.messageId;
      render();
      void locate(item);
    }
  }, { signal });
  list.element.addEventListener('pointerover', (event) => {
    if (event.pointerType === 'touch') return;
    const item = list.itemFrom(event.target);
    if (item) showPreview(item);
  }, { signal });
  function delayDismiss() {
    win.clearTimeout(previewTimer);
    previewTimer = win.setTimeout(hidePreview, 130);
  }
  list.element.addEventListener('pointerleave', delayDismiss, { signal });
  preview.element.addEventListener('pointerenter', () => win.clearTimeout(previewTimer), { signal });
  preview.element.addEventListener('pointerleave', delayDismiss, { signal });
  list.element.addEventListener('scroll', scheduleRender, { passive: true, signal });
  doc.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !preview.element.hidden) hidePreview();
  }, { signal });

  sideButton.addEventListener('click', () => {
    setPreferences({ side: prefs.side === 'right' ? 'left' : 'right' });
    options.onPreferencesChange?.(prefs);
  }, { signal });
  hideButton.addEventListener('click', () => {
    setPreferences({ hidden: true });
    restore.focus({ preventScroll: true });
    options.onPreferencesChange?.(prefs);
  }, { signal });
  restore.addEventListener('click', () => {
    setPreferences({ hidden: false });
    list.element.focus({ preventScroll: true });
    options.onPreferencesChange?.(prefs);
  }, { signal });

  async function watchIndex() {
    try {
      for await (const result of services.repository.watchIndex(conversationId, signal)) {
        if (signal.aborted) break;
        if (!result.ok) {
          if (result.error.code !== 'ABORTED') announce('暂时无法读取提问索引');
          break;
        }
        const index = result.value;
        if (index && (index.conversationId !== conversationId || index.revision <= revision)) continue;
        if (!index && revision) continue;
        revision = index?.revision ?? 0;
        const anchor = cursor ?? previewId ?? active;
        const oldPosition = list.indexOf(anchor);
        const prompts: NavigationItem[] = [];
        let owner: MessageId | null = null;
        promptForMessage.clear();
        for (const item of index?.items ?? []) {
          if (item.conversationId !== conversationId) continue;
          if (item.role === 'user') {
            prompts.push(item);
            owner = item.messageId;
          }
          if (owner !== null) promptForMessage.set(item.messageId, owner);
        }
        list.setItems(prompts);
        if (list.indexOf(cursor) < 0) cursor = null;
        updateChrome();
        if (!followReading() && oldPosition !== list.indexOf(anchor)) list.ensureVisible(anchor);
        render();
        const shown = list.items[list.indexOf(previewId)];
        if (shown) showPreview(shown);
      }
    } catch {
      if (!signal.aborted) announce('暂时无法读取提问索引');
    }
  }

  async function watchReading() {
    if (!services.navigation.watchReading) return;
    try {
      for await (const result of services.navigation.watchReading(conversationId, signal)) {
        if (signal.aborted) break;
        if (!result.ok) {
          readingId = null;
          if (followReading()) render();
          if (result.error.code !== 'ABORTED') announce('暂时无法跟踪阅读位置');
          break;
        }
        if (result.value && result.value.conversationId !== conversationId) continue;
        readingId = result.value?.messageId ?? null;
        if (followReading()) render();
      }
    } catch {
      if (signal.aborted) return;
      readingId = null;
      if (followReading()) render();
      announce('暂时无法跟踪阅读位置');
    }
  }

  if (!signal.aborted) {
    root.append(layer);
    updateChrome();
    let lastHeight: number | undefined;
    const resize = new win.ResizeObserver(() => {
      const height = list.element.clientHeight;
      if (lastHeight !== undefined && height !== lastHeight) list.ensureVisible(cursor ?? active);
      lastHeight = height;
      scheduleRender();
    });
    resize.observe(list.element);
    signal.addEventListener('abort', () => {
      pending?.abort();
      resize.disconnect();
      win.cancelAnimationFrame(frame);
      win.clearTimeout(previewTimer);
      win.clearTimeout(statusTimer);
      promptForMessage.clear();
      list.setItems([]);
      list.render(null, null);
      layer.remove();
    }, { once: true });
    void watchIndex();
    void watchReading();
  }
  return { setPreferences };
}
