import type { MessageId, NavigationItem } from '../../../shared';

/** The scroll extent represents every filtered message. Only nearby rows get elements. */
export class TickList {
  readonly element: HTMLDivElement;
  private readonly space: HTMLDivElement;
  private readonly rows = new Map<number, HTMLAnchorElement>();
  private positions = new Map<MessageId, number>();
  private itemsChanged = true;
  items: readonly NavigationItem[] = [];

  constructor(private readonly doc: Document, private readonly prefix: string,
    private readonly messageLink?: (item: NavigationItem) => string | null) {
    this.element = doc.createElement('div');
    this.element.className = 'tm-rail-window';
    this.element.tabIndex = 0;
    this.element.setAttribute('role', 'listbox');
    this.element.setAttribute('aria-orientation', 'vertical');
    this.space = doc.createElement('div');
    this.space.className = 'tm-rail-space';
    this.space.setAttribute('role', 'presentation');
    this.element.append(this.space);
  }

  setItems(items: readonly NavigationItem[]) {
    this.items = items;
    this.itemsChanged = true;
    this.positions = new Map(items.map((item, index) => [item.messageId, index]));
    this.element.style.setProperty('--count', String(items.length));
  }

  indexOf(id: MessageId | null) {
    return id === null ? -1 : this.positions.get(id) ?? -1;
  }

  private get pitch() {
    return parseFloat(this.doc.defaultView!.getComputedStyle(this.element).getPropertyValue('--pitch'));
  }

  get pageSize() {
    return Math.max(1, Math.floor(this.element.clientHeight / this.pitch));
  }

  ensureVisible(id: MessageId | null) {
    const i = this.indexOf(id);
    const height = this.element.clientHeight;
    if (i < 0 || !height) return;
    const pitch = this.pitch;
    const top = i * pitch;
    const bottom = top + pitch;
    if (top < this.element.scrollTop) this.element.scrollTop = top;
    else if (bottom > this.element.scrollTop + height) this.element.scrollTop = bottom - height;
  }

  rowFor(id: MessageId | null) {
    return this.rows.get(this.indexOf(id));
  }

  itemFrom(target: EventTarget | null) {
    const row = target instanceof this.doc.defaultView!.Element ? target.closest<HTMLElement>('.tm-rail-option') : null;
    return row && this.space.contains(row) ? this.items[Number(row.dataset.index)] : undefined;
  }

  render(active: MessageId | null, cursor: MessageId | null) {
    const height = this.element.clientHeight;
    const pitch = this.pitch;
    const start = Math.max(0, Math.floor(this.element.scrollTop / pitch) - 2);
    const end = height ? Math.min(this.items.length, Math.ceil((this.element.scrollTop + height) / pitch) + 2) : 0;
    for (const [i, row] of this.rows) {
      if (i < start || i >= end) {
        row.remove();
        this.rows.delete(i);
      }
    }
    // Insert backwards so prepend, append and jumps all preserve accessibility-tree order.
    const keyboardFocus = this.element.matches(':focus-visible');
    let next: HTMLAnchorElement | null = null;
    for (let i = end - 1; i >= start; i--) {
      const item = this.items[i]!;
      let row = this.rows.get(i);
      const needsLabel = !row || this.itemsChanged;
      if (!row) {
        row = this.doc.createElement('a');
        row.tabIndex = -1;
        row.draggable = false;
        row.className = 'tm-rail-option';
        row.id = this.prefix + '-option-' + i;
        row.dataset.index = String(i);
        row.style.setProperty('--row', String(i));
        row.setAttribute('role', 'option');
        row.setAttribute('aria-posinset', String(i + 1));
        row.setAttribute('aria-selected', 'false');
        this.space.insertBefore(row, next);
        this.rows.set(i, row);
      }
      if (needsLabel) {
        const href = this.messageLink?.(item);
        if (href) row.href = href;
        else row.removeAttribute('href');
        const label = item.role === 'assistant' ? 'AI 回答' : '提问';
        row.setAttribute('aria-label', label + ' ' + (i + 1) + (item.preview ? '，' + item.preview : ''));
        row.setAttribute('aria-setsize', String(this.items.length));
      }
      const current = item.messageId === active;
      if (row.hasAttribute('aria-current') !== current) {
        row.setAttribute('aria-selected', String(current));
        if (current) row.setAttribute('aria-current', 'location');
        else row.removeAttribute('aria-current');
      }
      row.toggleAttribute('data-focus', keyboardFocus && item.messageId === cursor);
      next = row;
    }
    this.itemsChanged = false;
    const focus = this.rowFor(cursor);
    if (focus) this.element.setAttribute('aria-activedescendant', focus.id);
    else this.element.removeAttribute('aria-activedescendant');
  }
}
