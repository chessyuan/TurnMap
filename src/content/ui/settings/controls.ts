import type { TurnMapError } from '../../../shared';

export { element } from '../panel/dom';
import { element } from '../panel/dom';

export function action(doc: Document, label: string, className = 'button') {
  const button = element(doc, 'button', className, label);
  button.type = 'button';
  return button;
}

export function group(doc: Document, title: string) {
  const section = element(doc, 'section', 'group');
  section.append(element(doc, 'h2', '', title));
  return section;
}

export function field(doc: Document, label: string, control: HTMLElement, description?: string) {
  const row = element(doc, 'label', 'field');
  const text = element(doc, 'span', 'field-text');
  text.append(element(doc, 'span', 'field-label', label));
  row.append(text, control);
  control.setAttribute('aria-label', label);
  if (description) {
    const hint = element(doc, 'small', '', description);
    text.append(hint);
  }
  return row;
}

export function option(doc: Document, value: string, label: string) {
  const node = element(doc, 'option', '', label);
  node.value = value;
  return node;
}

export function notice(doc: Document) {
  const node = element(doc, 'p', 'notice');
  node.setAttribute('role', 'status');
  return node;
}

export function report(node: HTMLElement, text: string, error = false) {
  node.textContent = text;
  node.classList.toggle('error', error);
}

export function problem(error: TurnMapError) {
  switch (error.code) {
    case 'ORDER_CONFLICT': return '内容已在其他窗口更新。';
    case 'NOT_FOUND': return '这条记录已移除。';
    case 'QUOTA_EXCEEDED': return '本地存储空间不足。';
    case 'STORAGE_BLOCKED': return '请关闭其他打开的 TurnMap 页面后重试。';
    case 'STORAGE_FAILED': return '无法读写本地数据，请重试。';
    case 'UNAVAILABLE': return '数据服务暂时不可用，请重试。';
    default: return error.message;
  }
}
