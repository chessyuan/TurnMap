import type { MessageHeading, MessageRef, MessageRole, NavigationItem } from '../../../shared';
import { button, element, roleLabel } from '../panel/dom';

export const targetKey = (ref: MessageRef) => JSON.stringify([ref.conversationId, ref.messageId, ref.headingId ?? null]);

export function messageTarget({ conversationId, messageId, headingId }: MessageRef): MessageRef {
  return headingId === undefined ? { conversationId, messageId } : { conversationId, messageId, headingId };
}

export interface OutlineNode {
  readonly target: MessageRef;
  readonly key: string;
  readonly label: string;
  readonly role: MessageRole;
  readonly ordinal: number;
  readonly heading?: MessageHeading;
  readonly parent: OutlineNode | null;
  readonly children: OutlineNode[];
}

export function buildOutline(items: readonly NavigationItem[], members?: ReadonlySet<string>) {
  const roots: OutlineNode[] = [];
  const byKey = new Map<string, OutlineNode>();
  let question: OutlineNode | null = null;

  function add(item: NavigationItem, ordinal: number, parent: OutlineNode | null, heading?: MessageHeading) {
    const target: MessageRef = { conversationId: item.conversationId, messageId: item.messageId,
      ...(heading ? { headingId: heading.id } : {}) };
    const key = targetKey(target);
    const node: OutlineNode = { target, key, ordinal, role: item.role, parent, children: [],
      label: heading?.text || item.preview || (item.role === 'user' ? '用户提问' : 'AI 回答'),
      ...(heading ? { heading } : {}) };
    (parent?.children ?? roots).push(node);
    byKey.set(key, node);
    return node;
  }

  items.forEach((item, i) => {
    if (item.role === 'user') question = null;
    if (members && !members.has(item.messageId)) return;
    const message = add(item, i + 1, question);
    if (item.role === 'user') { question = message; return; }
    const headings: OutlineNode[] = [];
    for (const heading of item.headings ?? []) {
      while (headings.length && headings.at(-1)!.heading!.level >= heading.level) headings.pop();
      headings.push(add(item, i + 1, headings.at(-1) ?? message, heading));
    }
  });
  return { roots, byKey };
}

/** Filters labels already on screen. Full-text search is delegated to SearchService. */
export function filterOutline(nodes: readonly OutlineNode[], text: string, role: MessageRole | undefined): readonly OutlineNode[] {
  const needle = text.trim().toLocaleLowerCase();
  if (!needle && !role) return nodes;
  function visit(branch: readonly OutlineNode[]): OutlineNode[] {
    const visible: OutlineNode[] = [];
    for (const node of branch) {
      const children = visit(node.children);
      if (role && node.role !== role) visible.push(...children);
      else if (children.length || node.label.toLocaleLowerCase().includes(needle)) visible.push({ ...node, children });
    }
    return visible;
  }
  return visit(nodes);
}

export interface OutlineControls {
  readonly isExpanded: (node: OutlineNode) => boolean;
  readonly readingKey: string | null;
  readonly saved: ReadonlySet<string>;
  readonly headingJumps: boolean;
  readonly headingBookmarks: boolean;
  readonly busy: boolean;
  readonly toggle: (node: OutlineNode) => void;
  readonly locate: (target: MessageRef) => void;
  readonly bookmark: (node: OutlineNode) => void;
}

export function outlineList(doc: Document, nodes: readonly OutlineNode[], controls: OutlineControls): HTMLUListElement {
  const list = element(doc, 'ul');
  for (const node of nodes) {
    const li = element(doc, 'li');
    const row = element(doc, 'div', 'tm-row');
    const isOpen = controls.isExpanded(node);
    if (node.children.length) {
      const fold = button(doc, isOpen ? '▾' : '▸', (isOpen ? '折叠 ' : '展开 ') + node.label, () => controls.toggle(node), 'tm-icon tm-fold');
      fold.setAttribute('aria-expanded', String(isOpen));
      fold.dataset.focus = 'fold' + node.key;
      row.append(fold);
    } else row.append(element(doc, 'span', 'tm-fold-space'));
    const jump = button(doc, '', '定位到 ' + node.label, () => controls.locate(node.target), 'tm-jump');
    jump.append(element(doc, 'span', 'tm-meta', node.heading ? 'H' + node.heading.level : roleLabel(node.role) + ' · 第 ' + node.ordinal + ' 条'), node.label);
    jump.dataset.target = node.key;
    jump.dataset.focus = 'jump' + node.key;
    if (node.key === controls.readingKey) jump.setAttribute('aria-current', 'location');
    if (node.heading && !controls.headingJumps) { jump.disabled = true; jump.title = '当前定位服务未提供标题定位'; }
    row.append(jump);
    if (!node.heading || controls.headingBookmarks) {
      const saved = controls.saved.has(node.key);
      const star = button(doc, saved ? '★' : '☆', (saved ? '取消收藏 ' : '收藏 ') + node.label, () => controls.bookmark(node), 'tm-icon');
      star.dataset.focus = 'star' + node.key;
      star.setAttribute('aria-pressed', String(saved));
      star.disabled = controls.busy;
      row.append(star);
    }
    li.append(row);
    if (isOpen && node.children.length) {
      const nested = outlineList(doc, node.children, controls);
      nested.className = 'tm-branch';
      li.append(nested);
    }
    list.append(li);
  }
  return list;
}
