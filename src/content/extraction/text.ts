import { Visibility } from './visible';
import type { MessageHeading } from '../../shared';

const attachment = '[data-testid="attachment"],[data-testid^="file-attachment"],[data-attachment-name],[data-testid="attachment-pill"]';
const controls = 'button,[role="button"],select,[role="status"],[role="menu"],[role="tooltip"]';
const blocks = /^(P|DIV|SECTION|ARTICLE|LI|UL|OL|BLOCKQUOTE|TR|TABLE)$/;

function literal(node: Node, visible: Visibility, root: Element): string {
  if (node.nodeType === 3) return node.nodeValue ?? '';
  if (node.nodeType !== 1) return '';
  const el = node as Element;
  if (!visible.allows(el) || (el !== root && el.matches(controls + ',[data-message-author-role]'))) return '';
  if (el.tagName === 'BR') return '\n';
  if (el.matches('details:not([open])')) {
    const summary = el.querySelector(':scope > summary');
    return summary ? literal(summary, visible, root) : '';
  }
  return Array.from(el.childNodes, (child) => literal(child, visible, root)).join('');
}

/** Serialize only the public message body. Code whitespace and heading levels survive the text-only port. */
export function messageText(body: Element, visible: Visibility,
  onHeading?: (element: Element, level: MessageHeading['level'], text: string) => void): string {
  const parts: string[] = [];
  function line() {
    if (parts.length && !parts.at(-1)?.endsWith('\n')) parts.push('\n');
  }
  function visit(node: Node, preserve = false) {
    if (node.nodeType === 3) {
      let value = node.nodeValue ?? '';
      if (!preserve) {
        value = value.replace(/[ \t\r\n\f]+/g, ' ');
        if (!parts.length || /\s$/.test(parts.at(-1)!)) value = value.trimStart();
      }
      if (value) parts.push(value);
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    if (!visible.allows(el) || (el !== body && el.hasAttribute('data-message-author-role'))) return;
    if (el.matches(attachment)) {
      const nameNode = el.querySelector('[data-testid="file-name"],[data-filename]');
      const label = (nameNode && visible.allows(nameNode) ? literal(nameNode, visible, nameNode) : '')
        || el.getAttribute('aria-label') || literal(el, visible, el);
      line();
      parts.push(label.trim() ? '[附件：' + label.trim() + ']' : '[附件]');
      line();
      return;
    }
    if (el.matches(controls)) return;
    if (el.tagName === 'IMG') {
      const label = el.getAttribute('alt')?.trim();
      parts.push(label ? '[图片：' + label + ']' : '[图片]');
      return;
    }
    if (el.tagName === 'PRE') {
      const code = Array.from(el.querySelectorAll('code')).find((child) => visible.allows(child)) ?? el;
      const value = literal(code, visible, code);
      const tick = '`';
      const runs = value.match(/`+/g) ?? [];
      const fence = tick.repeat(runs.reduce((size, run) => Math.max(size, run.length + 1), 3));
      const language = code.className.match(/(?:^|\s)language-([\w+#.-]+)/)?.[1] ?? '';
      line();
      parts.push(fence + language + '\n' + value + (value.endsWith('\n') ? '' : '\n') + fence);
      line();
      return;
    }
    if (el.tagName === 'BR') { parts.push('\n'); return; }
    if (el.matches('details:not([open])')) {
      const summary = el.querySelector(':scope > summary');
      if (summary) visit(summary);
      return;
    }
    const heading = /^H([1-6])$/.exec(el.tagName);
    const block = Boolean(heading) || blocks.test(el.tagName);
    if (block) line();
    const headingStart = parts.length;
    if (heading) parts.push('#'.repeat(Number(heading[1])) + ' ');
    const keepSpace = preserve || el.matches('.whitespace-pre-wrap,.whitespace-pre-line')
      || /^(pre|pre-wrap|break-spaces)$/.test(el.ownerDocument.defaultView?.getComputedStyle(el).whiteSpace ?? '');
    for (const child of el.childNodes) visit(child, keepSpace);
    if (heading) {
      const label = parts.slice(headingStart + 1).join('').trim();
      if (label) onHeading?.(el, Number(heading[1]) as MessageHeading['level'], label);
      else parts.length = headingStart;
    }
    if (block) line();
  }
  visit(body);
  return parts.join('').trim();
}
