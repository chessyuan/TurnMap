import type { NavigationItem, TurnMapSettings } from '../../../shared';

const lengths = { short: 36, standard: 80, long: 120 } as const;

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
    hide() {
      element.hidden = true;
      position.textContent = '';
      text.textContent = '';
    },
    show(item: NavigationItem, ordinal: number, total: number, length: TurnMapSettings['previewLength'], partial = false) {
      const label = item.role === 'assistant' ? 'AI 回答' : '提问';
      position.textContent = label + ' ' + ordinal + ' / ' + total + (partial ? '（已加载）' : '');
      const preview = Array.from(item.preview);
      const limit = lengths[length];
      text.textContent = preview.length > limit ? preview.slice(0, limit - 1).join('') + '…' : item.preview || '暂无文本预览';
      element.dataset.length = length;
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
