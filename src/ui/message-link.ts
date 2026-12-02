export function addMessageLink(notice: HTMLElement, href: string) {
  const link = notice.ownerDocument.createElement('a');
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = '在新标签页打开这条消息';
  notice.append(' ', link);
}
