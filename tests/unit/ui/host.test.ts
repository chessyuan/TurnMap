// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { ensureHost } from '../../../src/ui/host';

it('reuses its own mounted root when the page already owns a tag of the same name', () => {
  const original = document.createElement('turnmap-extension-root');
  const pageRoot = original.attachShadow({ mode: 'open' });
  document.body.append(original);
  const root = ensureHost(document);
  expect(ensureHost(document)).toBe(root);
  expect(root.mode).toBe('open');
  expect(root.childElementCount).toBe(0);
  expect(root).not.toBe(pageRoot);
});
