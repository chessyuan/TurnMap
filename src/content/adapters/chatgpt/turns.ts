import type { ConversationMessage, MessageRole } from '../../../shared';
import { messageText } from '../../extraction/text';
import { RenderedHeadings } from '../../extraction/headings';
import { Visibility } from '../../extraction/visible';

const author = '[data-message-author-role]';
const roleMarker = '[data-turn],[data-chatgpt-search-unit-key],[data-content-search-unit-key]';
const unit = '[data-testid^="conversation-turn-"],' + roleMarker + ',' + author;
const publicBody = '.markdown,.whitespace-pre-wrap,[data-message-content],[data-testid="message-content"],[data-response-body],[data-user-message-bubble="true"]';
const shellAttributes = ['data-turn-id-container', 'data-turn-key', 'data-turn-id'] as const;
interface ShellHint { selectors: string[]; role: MessageRole; at: number }
const observedShells = new WeakMap<Element, { id: string; hints: Map<string, ShellHint> }>();

function attributeSelector(attribute: string, value: string, token = false) {
  return '[' + attribute + (token ? '~=' : '=') + '"' + CSS.escape(value) + '"]';
}

function messageSelector(id: string) {
  return attributeSelector('data-message-id', id) + ',' + attributeSelector('data-chatgpt-search-message-ids', id, true);
}

/** Shell keys and window-local turn numbers are scroll hints only. */
export function findTurnShell(root: Element, target: { conversationId: string; messageId: string }): Element | undefined {
  const prior = observedShells.get(root);
  const remembered = prior?.id === target.conversationId ? prior.hints.get(target.messageId) : undefined;
  const candidates = [messageSelector(target.messageId), ...shellAttributes.map(attr => attributeSelector(attr, target.messageId)),
    ...(remembered && Date.now() - remembered.at < 60_000 ? remembered.selectors : [])];
  const visible = new Visibility();
  for (const selector of candidates) {
    const matches = Array.from(root.querySelectorAll(selector)).filter(el => {
      const tagged = el.closest('[data-conversation-id]')?.getAttribute('data-conversation-id') ??
        el.closest('[data-chatgpt-conversation-selection-target]')?.getAttribute('data-chatgpt-conversation-selection-target');
      return (!tagged || tagged === target.conversationId) && visible.allows(el);
    });
    if (matches.length !== 1) continue;
    const match = matches[0]!;
    // A virtualizer can keep a turn key or slot number and replace its question.
    // A different live ID of the same role invalidates the hint before any scroll.
    if (remembered && [match, ...match.querySelectorAll(author + ',' + roleMarker)].some(node => {
      if (roleOf(node) !== remembered.role || !visible.allows(node)) return false;
      const id = stableId(node, match, false, visible);
      return id && id !== target.messageId;
    })) continue;
    return match;
  }
}

/** A display:contents marker has no box. Its public message body still participates in layout. */
export function messageBox(source: Element, visible: Visibility) {
  if (source.ownerDocument.defaultView?.getComputedStyle(source).display !== 'contents') return source;
  return Array.from(source.querySelectorAll(publicBody + ',p,pre,span,h1,h2,h3,h4,h5,h6')).find(el => {
    const authorNode = el.closest(author);
    return (!authorNode || authorNode === source || !source.contains(authorNode)) &&
      visible.allows(el) && el.getBoundingClientRect().height > 0;
  }) ?? source;
}

export interface RenderedMessage {
  message: ConversationMessage;
  element: Element;
  headingTargets: ReadonlyMap<string, Element>;
  position: { index: number; list: Element } | null;
}

export function unitsIn(root: Element): Element[] {
  if (root.matches(unit)) return [root];
  return Array.from(root.querySelectorAll(unit)).filter((el) => {
    const parent = el.parentElement?.closest(unit);
    return !parent || !root.contains(parent);
  });
}

function outerUnit(el: Element): Element | null {
  let owner = el.closest(unit);
  while (owner) {
    const parent = owner.parentElement?.closest(unit);
    if (!parent) break;
    owner = parent;
  }
  return owner;
}

function roleOf(el: Element): MessageRole | null {
  const key = el.getAttribute('data-chatgpt-search-unit-key') ?? el.getAttribute('data-content-search-unit-key');
  const role = el.getAttribute('data-message-author-role') ?? el.getAttribute('data-turn') ?? key?.split(':').at(-1);
  return role === 'assistant' || role === 'user' ? role : null;
}

function stableId(source: Element, turn: Element, single: boolean, visible: Visibility): string | null {
  const attr = 'data-message-id';
  const own = source.closest('[' + attr + ']');
  if (own && turn.contains(own)) {
    const id = own.getAttribute(attr)?.trim();
    if (id && (own === source || single)) return id;
  }
  const ids = new Set<string>();
  for (const el of source.querySelectorAll('[' + attr + ']')) {
    const nested = el.closest(author);
    if (!visible.allows(el) || (nested && nested !== source)) continue;
    const id = el.getAttribute(attr)?.trim();
    if (id) ids.add(id);
  }
  if (!ids.size) {
    const marker = source.getAttribute('data-chatgpt-search-message-ids')
      ?? (single ? turn.getAttribute('data-chatgpt-search-message-ids') : null);
    // The rendered answer unit can repeat one message ID. Distinct IDs are ambiguous.
    if (marker) {
      const tokens = marker.trim().split(/\s+/u);
      if (/^[\w-]+$/u.test(tokens[0]!) && tokens.every(token => token === tokens[0])) return tokens[0]!;
    }
  }
  return ids.size === 1 ? [...ids][0]! : null;
}

function listPosition(source: Element): RenderedMessage['position'] {
  const item = source.closest('[aria-posinset]');
  const list = item?.parentElement?.closest('[role="feed"],[role="list"],ol,ul');
  if (!list || !item?.matches('article,li,[role="listitem"],[role="article"]')) return null;
  const pos = Number(item.getAttribute('aria-posinset'));
  const size = Number(item.getAttribute('aria-setsize'));
  return Number.isSafeInteger(pos) && pos > 0 && (size === -1 || Number.isSafeInteger(size) && size >= pos) ? { index: pos, list } : null;
}

/** Remember a node's previous route until its public message identity changes. */
export type NodeOwners = WeakMap<Element, { conversationId: string; messageId: string }>;

export class TurnReader {
  private cache = new WeakMap<Element, RenderedMessage[]>();

  constructor(private readonly id: string, private readonly owners: NodeOwners) {}

  invalidate(records: readonly MutationRecord[]): void {
    for (const record of records) {
      const el = record.target.nodeType === 1 ? record.target as Element : record.target.parentElement;
      if (!el) continue;
      const owner = outerUnit(el);
      if (owner) this.cache.delete(owner);
      else if (record.type === 'attributes' || el.closest('style')) this.cache = new WeakMap();
      for (const node of record.addedNodes) {
        if (node.nodeType === 1) for (const turn of unitsIn(node as Element)) this.cache.delete(turn);
      }
    }
  }

  read(root: Element, visible: Visibility): RenderedMessage[] {
    const rows = new Map<string, RenderedMessage>();
    let shells = observedShells.get(root);
    if (shells?.id !== this.id) {
      shells = { id: this.id, hints: new Map() };
      observedShells.set(root, shells);
    }
    for (const turn of unitsIn(root)) {
      let entries = this.cache.get(turn);
      if (!entries) {
        entries = this.extract(turn, visible);
        this.cache.set(turn, entries);
        for (const row of entries) {
          const selectors: string[] = [];
          for (const attr of [...shellAttributes, 'data-testid']) {
            const shell = row.element.closest(attr === 'data-testid' ? '[data-testid^="conversation-turn-"]' : '[' + attr + ']');
            const key = shell && root.contains(shell) && shell.getAttribute(attr);
            if (key) selectors.push(attributeSelector(attr, key));
          }
          if (selectors.length) shells.hints.set(row.message.messageId, { selectors, role: row.message.role, at: Date.now() });
          else shells.hints.delete(row.message.messageId);
        }
      }
      for (const row of entries) {
        const prior = rows.get(row.message.messageId);
        if (prior?.message.state === 'final' && row.message.state === 'streaming') continue;
        rows.set(row.message.messageId, row);
      }
    }
    return [...rows.values()];
  }

  find(root: Element, messageId: string, headingId?: string): Element | undefined {
    const visible = new Visibility();
    let found: RenderedMessage | undefined;
    const selector = messageSelector(messageId);
    const markers = root.matches(selector) ? [root] : Array.from(root.querySelectorAll(selector));
    const turns = new Set(markers.map(outerUnit));
    for (const turn of turns) {
      if (!turn || !root.contains(turn)) continue;
      for (const row of this.extract(turn, visible, messageId)) {
        if (found && headingId !== undefined) return undefined;
        if (found?.message.state !== 'final' || row.message.state !== 'streaming') found = row;
      }
    }
    return headingId === undefined ? found?.element : found?.headingTargets.get(headingId);
  }

  private extract(turn: Element, visible: Visibility, targetId?: string): RenderedMessage[] {
    if (!visible.allows(turn)) return [];
    const tagged = turn.closest('[data-conversation-id]')?.getAttribute('data-conversation-id') ??
      turn.closest('[data-chatgpt-conversation-selection-target]')?.getAttribute('data-chatgpt-conversation-selection-target');
    if (tagged && tagged !== this.id) return [];
    let sources = (turn.matches(author) ? [turn] : Array.from(turn.querySelectorAll(author)))
      .filter(el => roleOf(el) !== null && visible.allows(el));
    if (!sources.length) sources = turn.matches(roleMarker) ? [turn] : Array.from(turn.querySelectorAll(roleMarker));
    const rows: RenderedMessage[] = [];
    for (const source of sources) {
      const role = roleOf(source);
      const enclosingAuthor = source.parentElement?.closest(author);
      if (!role || !visible.allows(source) || (enclosingAuthor && turn.contains(enclosingAuthor))) continue;
      const id = stableId(source, turn, sources.length === 1, visible);
      if (!id || (targetId !== undefined && targetId !== id)) continue;
      const prior = this.owners.get(source);
      if (prior?.messageId === id && prior.conversationId !== this.id) continue;
      this.owners.set(source, { conversationId: this.id, messageId: id });
      // A role-only turn may also contain product controls. Require a recognizable message body.
      const bodyMarkers = publicBody + ',[data-testid^="file-attachment"],[data-testid="attachment"],[data-attachment-name],[data-testid="attachment-pill"]';
      const bodies = source.matches(publicBody) ? [source]
        : Array.from(source.querySelectorAll(bodyMarkers)).filter((el) => {
          const parent = el.parentElement?.closest(publicBody);
          return (!parent || !source.contains(parent)) && (!el.closest(author) || el.closest(author) === source);
        });
      if (!bodies.length) {
        if (source.matches(author) || !source.childElementCount) bodies.push(source);
        else bodies.push(...Array.from(source.children).filter((el) => el.matches('p,pre,blockquote,ul,ol,h1,h2,h3,h4,h5,h6')));
      }
      const collector = new RenderedHeadings();
      const text = bodies.map((body) => messageText(body, visible, collector.add)).filter(Boolean).join('\n');
      if (!text) continue;
      const headings = collector.finish();
      const streaming = source.matches('[data-is-streaming="true"],[aria-busy="true"],.result-streaming')
        || Array.from(source.querySelectorAll('.result-streaming,[data-is-streaming="true"]')).some((node) => visible.allows(node));
      const final = source.matches('[data-is-streaming="false"],[data-message-status="finished"]');
      rows.push({
        message: { conversationId: this.id, messageId: id, role, text, headings: headings.descriptors,
          state: streaming ? 'streaming' : role === 'user' || final ? 'final' : 'unknown' },
        element: messageBox(source, visible), headingTargets: headings.targets, position: sources.length === 1 ? listPosition(source) : null,
      });
    }
    return rows;
  }
}

export function atStart(root: Element, first: RenderedMessage | undefined, visible: Visibility): boolean {
  if (!first || root.closest('[aria-busy="true"]') || first.element.closest('[aria-busy="true"]')) return false;
  const declaredFirst = root.getAttribute('data-first-message-id');
  if (declaredFirst) return declaredFirst === first.message.messageId;
  if (first.position?.index === 1) return true;
  for (const marker of root.querySelectorAll('[data-testid="conversation-start"],[data-first-message-id]')) {
    if (!visible.allows(marker) || marker.closest(unit + ',' + publicBody)) continue;
    const conversation = marker.closest('[data-conversation-id]')?.getAttribute('data-conversation-id');
    if (conversation && conversation !== first.message.conversationId) continue;
    const declared = marker.getAttribute('data-first-message-id');
    if (declared) { if (declared === first.message.messageId) return true; continue; }
    if (marker.nextElementSibling === outerUnit(first.element)) return true;
  }
  return false;
}
