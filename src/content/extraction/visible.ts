// Prune excluded branches before accessing any descendant text node.
const excluded = [
  'script', 'style', 'template', 'noscript', 'svg', 'canvas', 'iframe', 'form', 'textarea', 'input',
  '[hidden]', '[inert]', '[aria-hidden="true" i]', '[data-state="closed"]', '[contenteditable="true"]', '[contenteditable="plaintext-only"]',
  '.sr-only', '.visually-hidden', 'nav', 'aside', 'dialog', '[role="dialog"]', '[role="toolbar"]',
  '[data-message-author-role]:not([data-message-author-role="user"]):not([data-message-author-role="assistant"])',
  '[data-app-shell-active-page="false"]', '[data-app-action-timeline-scroll][role="presentation"]',
  '[data-turn="system"]', '[data-turn="developer"]', '[data-turn="tool"]', '[data-turn="analysis"]',
  '[data-role="system"]', '[data-role="developer"]', '[data-role="tool"]',
  '[data-message-channel]:not([data-message-channel="final"])', '[data-channel]:not([data-channel="final"])',
  '[data-testid*="reasoning" i]', '[data-testid*="thought" i]', '[data-testid*="thinking" i]',
  '[data-testid*="analysis" i]', '[data-testid*="tool-call" i]', '[data-is-thinking="true"]',
  '[data-message-content-type*="reason" i]', '[data-message-content-type*="thought" i]',
  '[data-testid*="turn-action"]', '[data-testid*="copy"]', '[data-testid*="code-block-header"]',
  '[data-testid*="code-block-toolbar"]',
].join(',');

export class Visibility {
  private readonly cache = new WeakMap<Element, boolean>();

  allows(element: Element): boolean {
    const cached = this.cache.get(element);
    if (cached !== undefined) return cached;
    const parent = element.parentElement;
    let allowed = !element.matches(excluded) && (!parent || this.allows(parent));
    if (allowed && parent?.matches('details:not([open])') && element.tagName !== 'SUMMARY') allowed = false;
    if (allowed) {
      const style = element.ownerDocument.defaultView?.getComputedStyle(element);
      allowed = style?.display !== 'none' && style?.visibility !== 'hidden' && style?.visibility !== 'collapse'
        && style?.contentVisibility !== 'hidden' && style?.opacity !== '0';
      if (style && (/^(hidden|clip)$/.test(style.overflowY || style.overflow) && (style.height === '0px' || style.maxHeight === '0px')
        || /^(hidden|clip)$/.test(style.overflowX || style.overflow) && (style.width === '0px' || style.maxWidth === '0px'))) allowed = false;
    }
    this.cache.set(element, allowed);
    return allowed;
  }
}
