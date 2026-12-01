import { element } from './dom';
import { panelStyles } from './styles';

const tabs = { search: '搜索', toc: '目录', bookmarks: '收藏', topics: '主题' } as const;
export type Tab = keyof typeof tabs;
export const tabOrder = Object.keys(tabs) as Tab[];
let nextId = 0;

export function drawer(root: ShadowRoot) {
  const doc = root.ownerDocument;
  const id = 'turnmap-panel-' + ++nextId;
  const layer = element(doc, 'div', 'tm-panel-layer');
  const style = element(doc, 'style', '', panelStyles);
  const launcher = element(doc, 'button', 'tm-launch');
  launcher.type = 'button';
  launcher.setAttribute('aria-label', '打开对话导航');
  launcher.setAttribute('aria-controls', id);
  launcher.setAttribute('aria-expanded', 'false');
  launcher.title = '打开对话导航';
  launcher.append(element(doc, 'span', 'tm-lens'));
  const panel = element(doc, 'section', 'tm-drawer');
  panel.id = id;
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-labelledby', id + '-title');
  panel.hidden = true;
  const head = element(doc, 'div', 'tm-head');
  const title = element(doc, 'h2', '', '对话导航');
  title.id = id + '-title';
  const close = element(doc, 'button', 'tm-close', '×');
  close.type = 'button';
  close.title = '关闭对话导航';
  close.setAttribute('aria-label', close.title);
  head.append(title, close);

  const tablist = element(doc, 'div', 'tm-tabs');
  tablist.setAttribute('role', 'tablist');
  tablist.setAttribute('aria-label', '导航视图');
  const buttons = new Map<Tab, HTMLButtonElement>();
  for (const tab of tabOrder) {
    const control = element(doc, 'button', '', tabs[tab]);
    control.type = 'button';
    control.id = id + '-' + tab;
    control.setAttribute('role', 'tab');
    control.setAttribute('aria-controls', id + '-body');
    buttons.set(tab, control);
    tablist.append(control);
  }
  const tools = element(doc, 'div', 'tm-tools');
  const input = element(doc, 'input');
  input.type = 'search';
  input.autocomplete = 'off';
  const role = element(doc, 'select');
  role.setAttribute('aria-label', '筛选角色');
  for (const [value, label] of [['', '全部角色'], ['user', '用户'], ['assistant', 'AI']] as const) {
    const option = element(doc, 'option', '', label);
    option.value = value;
    role.append(option);
  }
  tools.append(input, role);
  const body = element(doc, 'div', 'tm-body');
  body.id = id + '-body';
  body.setAttribute('role', 'tabpanel');
  const notice = element(doc, 'div', 'tm-footer');
  notice.setAttribute('role', 'status');
  const history = element(doc, 'div', 'tm-footer');
  panel.append(head, tablist, tools, body, notice, history);
  layer.append(style, launcher, panel);
  root.append(layer);
  return { layer, panel, body, launcher, close, buttons, tools, input, role, notice, history };
}

/** Keep a keyboard or text editing position across an asynchronous index revision. */
export function replaceBody(root: ShadowRoot, body: HTMLElement, content: DocumentFragment) {
  const active = root.activeElement;
  const key = active instanceof HTMLElement && body.contains(active) ? active.dataset.focus : undefined;
  const textField = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement ? active : null;
  const selection = textField ? [textField.selectionStart, textField.selectionEnd] as const : null;
  const hadEditor = Boolean(body.querySelector('form'));
  const scroll = body.scrollTop;
  body.replaceChildren(content);
  body.scrollTop = scroll;
  if (!hadEditor && body.querySelector('form') && active && key) {
    body.querySelector<HTMLElement>('form textarea, form input')?.focus({ preventScroll: true });
    return;
  }
  if (!key) return;
  const next = Array.from(body.querySelectorAll<HTMLElement>('[data-focus]')).find(control => control.dataset.focus === key);
  next?.focus({ preventScroll: true });
  if (selection && (next instanceof HTMLInputElement || next instanceof HTMLTextAreaElement)) {
    next.setSelectionRange(...selection);
  }
}
