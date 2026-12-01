import type { MessageRole, Result, TurnMapError } from '../../../shared';

export type RunWrite = (operation: () => Promise<Result<unknown>>, committed?: () => void) => void;

export function element<K extends keyof HTMLElementTagNameMap>(
  doc: Document, tag: K, className = '', text = '',
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

export function button(doc: Document, text: string, label: string, click: () => void, className = '') {
  const control = element(doc, 'button', className, text);
  control.type = 'button';
  control.setAttribute('aria-label', label);
  control.title = label;
  control.addEventListener('click', click);
  return control;
}

export const roleLabel = (role: MessageRole) => role === 'user' ? '用户' : 'AI';

export function errorMessage(error: TurnMapError): string {
  switch (error.code) {
    case 'NOT_RENDERED': return '该节点尚未在页面中显示。';
    case 'NOT_FOUND': return '索引中尚无此项。';
    case 'STALE_CURSOR': return '索引已更新，请重新搜索。';
    case 'CONVERSATION_CHANGED': return '当前对话已切换。';
    case 'QUOTA_EXCEEDED': return '本地存储空间不足。';
    case 'ABORTED': return '操作已取消。';
    default: return error.message || '操作未完成，请重试。';
  }
}
