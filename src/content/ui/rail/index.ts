import { DEFAULT_SETTINGS, type ConversationId, type MessageId, type MessageRepository,
  type NavigationItem, type NavigationService, type TurnDirectory, type TurnMapSettings } from '../../../shared';
import { createPreview } from '../preview';
import { railStyles } from './styles';
import { TickList } from './tick-list';
import { addMessageLink } from '../../../ui/message-link';

export interface RailPreferences extends Pick<TurnMapSettings,
  'side' | 'theme' | 'messageRole' | 'density' | 'previewEnabled' | 'previewLength'> {
  readonly hidden: boolean;
}

type RailServices = {
  readonly directory?: TurnDirectory;
  readonly repository: Pick<MessageRepository, 'watchIndex'>;
  readonly navigation: Pick<NavigationService, 'locate' | 'watchReading' | 'messageLink'>;
};

export type RailOptions = Partial<RailPreferences>;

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
  const list = new TickList(doc, prefix, services.navigation.messageLink);
  const preview = createPreview(doc, prefix + '-preview');
  const status = doc.createElement('div');
  status.className = 'tm-rail-status';
  status.setAttribute('role', 'status');
  const directory = services.directory;
  let requestedEarlier = false;
  let browsingEarlier = false;
  const older = doc.createElement('button');
  older.type = 'button';
  older.className = 'tm-rail-older';
  older.hidden = true;
  if (directory) {
    older.addEventListener('click', () => { requestedEarlier = true; directory.loadMore(); }, { signal });
    nav.append(older);
  }
  nav.append(list.element);
  layer.append(style, nav, preview.element, status);

  let prefs: RailPreferences = { ...DEFAULT_SETTINGS, hidden: !DEFAULT_SETTINGS.railVisible, ...options };
  let indexedItems: readonly NavigationItem[] = [];
  let active: MessageId | null = null;
  let readingId: MessageId | null = null;
  let hasSeenReading = false;
  const tickForMessage = new Map<MessageId, MessageId>();
  let cursor: MessageId | null = null;
  let choosingByKey = false;
  let pressed: { id: MessageId; x: number; y: number } | undefined;
  let previewId: MessageId | null = null;
  let hoverPoint: { pointerId: number; x: number; y: number; messageId: MessageId } | undefined;
  let describedRow: Element | undefined;
  let previewTimer = 0;
  let statusTimer = 0;
  let progressTimer = 0;
  let statusTarget: MessageId | null = null;
  let restoringFocus = false;
  let frame = 0;
  let revision = 0;
  let pending: { messageId: MessageId; controller: AbortController } | null = null;

  function stopLocate() {
    win.clearTimeout(progressTimer);
    const previous = pending;
    pending = null;
    previous?.controller.abort();
  }

  function clearStatus() {
    win.clearTimeout(statusTimer);
    statusTarget = null;
    status.textContent = '';
  }

  function hidePreview() {
    win.clearTimeout(previewTimer);
    previewId = null;
    preview.hide();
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
    if (prefs.hidden || !prefs.previewEnabled) return;
    win.clearTimeout(previewTimer);
    previewId = item.messageId;
    preview.show(item, list.indexOf(item.messageId) + 1, list.items.length, prefs.previewLength, directory?.hasMore);
    placePreview();
  }

  function render() {
    list.render(active, cursor);
    placePreview();
  }

  function scheduleRender() {
    if (!signal.aborted && !frame) frame = win.requestAnimationFrame(() => { frame = 0; render(); });
  }

  function followReading(keepPosition = false) {
    // The site can render several intermediate windows. Keep the selected tick under
    // the pointer until the jump settles, then apply the latest real observation.
    if (pending) return false;
    const id = readingId === null ? null : tickForMessage.get(readingId) ?? null;
    if (id === active) return false;
    active = id;
    if (keepPosition || (choosingByKey && cursor !== null) || (previewId && previewId === hoverPoint?.messageId)) return true;
    browsingEarlier = false;
    if (id !== null && cursor !== null && cursor !== id && list.element.matches(':focus-visible')) {
      cursor = id;
      hidePreview();
    }
    // The reading line can be several short messages above the end of the chat.
    // Keep the last ticks accessible without moving the actual reading marker.
    const remaining = list.items.length - list.indexOf(id);
    list.ensureVisible(id && remaining <= list.pageSize / 2 ? list.items.at(-1)!.messageId : id);
    return true;
  }

  function updateChrome() {
    layer.dataset.side = prefs.side;
    layer.dataset.theme = prefs.theme;
    layer.dataset.density = prefs.density;
    if (directory) {
      const action = directory.error ? '重试加载目录' : '加载更早 ' + directory.batchSize + ' 轮';
      older.hidden = !directory.hasMore;
      older.disabled = directory.loading;
      older.textContent = directory.loading ? '…' : directory.error ? '↻' : '⌃';
      older.title = directory.error ? directory.error + ' ' + action : action;
      older.setAttribute('aria-label', directory.loading ? '正在加载目录' : action);
      list.element.setAttribute('aria-busy', String(directory.loading));
    }
    nav.hidden = prefs.hidden || (!list.items.length && (!directory || older.hidden));
    status.hidden = prefs.hidden;
    const answers = prefs.messageRole === 'assistant';
    nav.setAttribute('aria-label', answers ? '对话回答' : '对话提问');
    list.element.setAttribute('aria-label', answers ? 'AI 回答导航' : '提问导航');
  }

  function updateItems() {
    const anchor = cursor ?? previewId ?? active;
    const oldPosition = list.indexOf(anchor);
    const focused = root.activeElement;
    const focusedId = list.itemFrom(focused)?.messageId ?? null;
    const oldFocusPosition = list.indexOf(focusedId);
    const previouslyRead = readingId !== null && tickForMessage.has(readingId);
    let stillRead = false;
    const role = prefs.messageRole === 'assistant' ? 'assistant' : 'user';
    const ticks: NavigationItem[] = [];
    let question: MessageId | null = null;
    tickForMessage.clear();
    for (const item of directory?.messagesWith(indexedItems) ?? indexedItems) {
      if (item.conversationId !== conversationId) continue;
      if (item.messageId === readingId) stillRead = true;
      if (item.role === role) {
        ticks.push(item);
        tickForMessage.set(item.messageId, item.messageId);
        if (role === 'user') question = item.messageId;
      } else if (question !== null) {
        tickForMessage.set(item.messageId, question);
      }
    }
    const count = list.items.length;
    const pinned = count > 0 && ticks.length > count && !browsingEarlier && !previewId && !focusedId &&
      !list.element.matches(':focus-visible') && ticks[count - 1]?.messageId === list.items[count - 1]!.messageId &&
      list.element.clientHeight > 0 && list.element.scrollHeight - list.element.clientHeight - list.element.scrollTop <= 1 &&
      (!active || count - list.indexOf(active) <= list.pageSize / 2);
    list.setItems(ticks);
    if (previouslyRead && !stillRead) readingId = null;
    if (pending && list.indexOf(pending.messageId) < 0) stopLocate();
    const lostNotice = statusTarget !== null && list.indexOf(statusTarget) < 0;
    const focusWasInNotice = lostNotice && status.contains(focused);
    if (lostNotice) clearStatus();
    if (previewId !== null && list.indexOf(previewId) < 0) hidePreview();
    if (list.indexOf(cursor) < 0) cursor = null;
    updateChrome();
    if (!followReading() && !pending && !browsingEarlier) {
      if (pinned) list.ensureVisible(ticks.at(-1)!.messageId);
      else if (oldPosition !== list.indexOf(anchor)) list.ensureVisible(anchor);
    }
    if (requestedEarlier && directory && !directory.loading) {
      requestedEarlier = false;
      if (!directory.error) {
        browsingEarlier = true;
        cursor = null;
        hidePreview();
        list.element.scrollTop = 0;
      }
    }
    // A virtual row is reused at the same ordinal. Keep keyboard focus tied to the message identity.
    if (!nav.hidden && (focusWasInNotice || (focusedId !== null && oldFocusPosition !== list.indexOf(focusedId)))) {
      cursor = list.indexOf(focusedId) < 0 ? null : focusedId;
      restoringFocus = true;
      if (list.items.length) list.element.focus({ preventScroll: true });
      else if (!older.hidden && !older.disabled) older.focus({ preventScroll: true });
      restoringFocus = false;
      list.ensureVisible(cursor);
    }
    render();
    const shown = list.items[list.indexOf(previewId)];
    if (shown) showPreview(shown);
  }

  function setPreferences(patch: Partial<RailPreferences>) {
    if (signal.aborted) return;
    const previous = prefs;
    prefs = { ...prefs, ...patch };
    const filterChanged = (previous.messageRole === 'assistant') !== (prefs.messageRole === 'assistant');
    if (prefs.hidden || !prefs.previewEnabled || filterChanged) hidePreview();
    if (prefs.hidden || filterChanged) {
      cursor = null;
      choosingByKey = false;
      pressed = undefined;
      stopLocate();
      clearStatus();
    }
    if (filterChanged) {
      updateItems();
      return;
    }
    updateChrome();
    if (prefs.density !== previous.density || prefs.hidden !== previous.hidden) list.ensureVisible(cursor ?? active);
    render();
    const shown = list.items[list.indexOf(previewId)];
    if (shown && prefs.previewLength !== previous.previewLength) showPreview(shown);
  }

  function announce(message: string, href?: string | null, target: MessageId | null = null) {
    hidePreview();
    clearStatus();
    statusTarget = target;
    status.textContent = message;
    if (href) addMessageLink(status, href);
    else statusTimer = win.setTimeout(clearStatus, 3500);
  }

  async function locate(item: NavigationItem) {
    stopLocate();
    choosingByKey = false;
    const operation = new AbortController();
    const clickedAt = list.element.scrollTop;
    pending = { messageId: item.messageId, controller: operation };
    hidePreview();
    clearStatus();
    const label = item.role === 'assistant' ? '回答' : '提问';
    const href = services.navigation.messageLink?.(item);
    // A wheel gesture cancels a queued click. Only suggest nudging a legacy
    // virtual list once this conversation has actually had a reading position.
    const progressText = href ? '正在由 ChatGPT 定位' + label + '…'
      : hasSeenReading ? '正在定位' + label + '。若页面停在空白处，请在对话中轻滚一下。'
      : '正在定位' + label + '，请稍候…';
    progressTimer = win.setTimeout(() => {
      if (!operation.signal.aborted && !signal.aborted) {
        clearStatus();
        statusTarget = item.messageId;
        status.textContent = progressText;
      }
    }, 600);
    try {
      const result = await services.navigation.locate({ conversationId, messageId: item.messageId }, operation.signal);
      if (operation.signal.aborted || signal.aborted || list.indexOf(item.messageId) < 0) return;
      if (!result.ok && result.error.code !== 'ABORTED') {
        announce(result.error.code === 'NOT_RENDERED'
          ? '此' + label + '尚未显示。请确认当前对话分支，或稍后重试。' : '暂时无法定位此' + label,
          href ?? services.navigation.messageLink?.(item), item.messageId);
      }
    } catch {
      if (!operation.signal.aborted && !signal.aborted) announce('暂时无法定位此消息', null, item.messageId);
    } finally {
      if (pending?.controller === operation) {
        win.clearTimeout(progressTimer);
        pending = null;
        // The reader may already have scrolled the rail to choose another turn.
        if (followReading(list.element.scrollTop !== clickedAt)) render();
        if (statusTarget === item.messageId && status.textContent === progressText) clearStatus();
      }
    }
  }

  function moveCursor(index: number) {
    const item = list.items[Math.max(0, Math.min(list.items.length - 1, index))];
    if (!item) return;
    choosingByKey = true;
    cursor = item.messageId;
    list.ensureVisible(cursor);
    render();
    showPreview(item);
  }

  list.element.addEventListener('keydown', (event) => {
    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.isComposing) return;
    const target = list.itemFrom(event.target)?.messageId ?? cursor;
    const index = list.indexOf(target ?? active);
    switch (event.key) {
      case 'ArrowDown': moveCursor(index + 1); break;
      case 'ArrowUp': moveCursor(index - 1); break;
      case 'PageDown': moveCursor(index + list.pageSize); break;
      case 'PageUp': moveCursor(index - list.pageSize); break;
      case 'Home': moveCursor(0); break;
      case 'End': moveCursor(list.items.length - 1); break;
      case 'Enter':
      case ' ': {
        const item = list.items[list.indexOf(target)];
        if (item && !event.repeat) void locate(item);
        break;
      }
      case 'Escape': choosingByKey = false; hidePreview(); break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
  }, { signal });

  list.element.addEventListener('focus', () => {
    if (!restoringFocus && list.element.matches(':focus-visible')) moveCursor(browsingEarlier ? 0 : Math.max(0, list.indexOf(active)));
  }, { signal });
  list.element.addEventListener('blur', () => { choosingByKey = false; cursor = null; hidePreview(); render(); }, { signal });
  list.element.addEventListener('pointerdown', event => {
    const item = list.itemFrom(event.target);
    pressed = event.button === 0 && item ? { id: item.messageId, x: event.clientX, y: event.clientY } : undefined;
  }, { signal });
  list.element.addEventListener('pointercancel', () => { pressed = undefined; }, { signal });
  list.element.addEventListener('click', (event) => {
    const down = pressed;
    pressed = undefined;
    let item = list.itemFrom(event.target);
    // A refresh can reuse the pressed row for another ID, or move the whole list
    // under a stationary pointer. Never activate the newly substituted message.
    if (event.detail && down && item?.messageId !== down.id) {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey ||
          Math.hypot(event.clientX - down.x, event.clientY - down.y) > 6) return;
      item = list.items[list.indexOf(down.id)];
    }
    if (item) {
      if ((event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) && list.rowFor(item.messageId)?.hasAttribute('href')) return;
      event.preventDefault();
      cursor = item.messageId;
      render();
      void locate(item);
    }
  }, { signal });
  function sameHoverPoint(event: PointerEvent) {
    return hoverPoint?.pointerId === event.pointerId && hoverPoint.x === event.clientX && hoverPoint.y === event.clientY;
  }
  function hover(event: PointerEvent) {
    // Layout can retarget a stationary pointer to a recycled tick when the branch changes.
    if (event.pointerType === 'touch' || sameHoverPoint(event)) return;
    const item = list.itemFrom(event.target);
    if (!item) return;
    const entered = hoverPoint?.messageId !== item.messageId || event.type === 'pointerover';
    hoverPoint = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, messageId: item.messageId };
    if (entered) showPreview(item);
  }
  list.element.addEventListener('pointerover', hover, { signal });
  list.element.addEventListener('pointermove', hover, { passive: true, signal });
  function delayDismiss() {
    win.clearTimeout(previewTimer);
    previewTimer = win.setTimeout(hidePreview, 130);
  }
  list.element.addEventListener('pointerleave', event => {
    if (!sameHoverPoint(event)) hoverPoint = undefined;
    delayDismiss();
  }, { signal });
  preview.element.addEventListener('pointerenter', () => win.clearTimeout(previewTimer), { signal });
  preview.element.addEventListener('pointerleave', delayDismiss, { signal });
  list.element.addEventListener('scroll', scheduleRender, { passive: true, signal });
  doc.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !preview.element.hidden) hidePreview();
  }, { signal });

  async function watchIndex() {
    try {
      for await (const result of services.repository.watchIndex(conversationId, signal)) {
        if (signal.aborted) break;
        if (!result.ok) {
          if (result.error.code !== 'ABORTED') announce('暂时无法读取消息索引');
          break;
        }
        const index = result.value;
        if (index && (index.conversationId !== conversationId || index.revision <= revision)) continue;
        revision = index?.revision ?? 0;
        indexedItems = index?.items ?? [];
        updateItems();
      }
    } catch {
      if (!signal.aborted) announce('暂时无法读取消息索引');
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
        if (readingId !== null) hasSeenReading = true;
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
      if (lastHeight !== undefined && height !== lastHeight && !browsingEarlier) list.ensureVisible(cursor ?? active);
      lastHeight = height;
      scheduleRender();
    });
    resize.observe(list.element);
    const unsubscribe = directory?.subscribe(updateItems);
    signal.addEventListener('abort', () => {
      unsubscribe?.();
      stopLocate();
      resize.disconnect();
      win.cancelAnimationFrame(frame);
      win.clearTimeout(previewTimer);
      win.clearTimeout(statusTimer);
      indexedItems = [];
      tickForMessage.clear();
      list.setItems([]);
      list.render(null, null);
      layer.remove();
    }, { once: true });
    void watchIndex();
    void watchReading();
  }
  return { setPreferences };
}
