import type { NavigationItem } from '../../../shared';

export function createPreview(doc: Document, id: string) {
  const element = doc.createElement('div');
  element.className = 'tm-rail-preview';
  element.id = id;
  element.setAttribute('role', 'tooltip');
  element.hidden = true;
  const position = doc.createElement('div');
  position.className = 'tm-rail-preview-position';
  const text = doc.createElement('div');
  text.className = 'tm-rail-preview-text';
  text.dir = 'auto';
  element.append(position, text);

  return {
    element,
    show(item: NavigationItem, ordinal: number, total: number) {
      position.textContent = '提问 ' + ordinal + ' / ' + total;
      text.textContent = item.preview || '此提问暂无文本预览';
      element.hidden = false;
    },
    place(anchor: DOMRect, side: 'left' | 'right') {
      const win = doc.defaultView!;
      const edge = 8;
      const width = element.offsetWidth;
      const height = element.offsetHeight;
      const inward = side === 'right' ? anchor.left - width - 4 : anchor.right + 4;
      const x = Math.max(edge, Math.min(inward, win.innerWidth - edge - width));
      const y = Math.max(edge, Math.min(anchor.top + (anchor.height - height) / 2, win.innerHeight - edge - height));
      element.style.left = Math.round(x) + 'px';
      element.style.top = Math.round(y) + 'px';
    },
  };
}
