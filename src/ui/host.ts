const HOST_TAG = 'turnmap-extension-root';

export function ensureHost(doc: Document): ShadowRoot {
  for (const host of doc.querySelectorAll(HOST_TAG + '[data-turnmap-host]')) {
    if (host.shadowRoot) return host.shadowRoot;
  }

  const host = doc.createElement(HOST_TAG);
  host.setAttribute('data-turnmap-host', '');
  const root = host.attachShadow({ mode: 'open' });
  doc.body.append(host);
  return root;
}
