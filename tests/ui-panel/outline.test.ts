import { expect, it } from 'vitest';
import { buildOutline, filterOutline, targetKey } from '../../src/content/ui/toc/outline';
import { highlightedExcerpt } from '../../src/content/ui/panel/search';
import { seed } from './fixture';

it('nests assistant headings under their question and retains distinct targets for identical labels', () => {
  const index = seed();
  const { roots, byKey } = buildOutline(index.items);
  expect(roots.map(node => node.label)).toEqual(['如何安排发布？', '有哪些风险？']);
  const ref = { conversationId: index.conversationId, messageId: 'a1', headingId: 'check' };
  expect(byKey.get(targetKey(ref))?.parent?.label).toBe('实施步骤');
  expect(byKey.get(targetKey({ ...ref, headingId: 'check-again' }))?.parent?.label).toBe('发布方案');
  const filtered = filterOutline(roots, '验收', 'assistant');
  expect(filtered.map(node => node.label)).toEqual(['发布方案']);
  expect(filtered[0]?.children).toHaveLength(2);
});

it('preserves conversation ordinals and does not attach a topic answer to an excluded question', () => {
  const { roots } = buildOutline(seed().items, new Set(['q1', 'a1', 'a2']));
  expect(roots.map(node => [node.label, node.ordinal])).toEqual([['如何安排发布？', 1], ['风险说明', 4]]);
});

it('renders shared UTF-16 offsets as text, rejects invalid ranges and never interprets markup', () => {
  const output = highlightedExcerpt(document, { conversationId: 'c', messageId: 'm', role: 'assistant',
    excerpt: '🤝<b>发布</b>', ranges: [{ start: 5, end: 7 }, { start: 6, end: 8 }, { start: 50, end: 99 }] });
  expect(output.textContent).toBe('🤝<b>发布</b>');
  expect(output.querySelectorAll('mark')).toHaveLength(1);
  expect(output.querySelector('mark')?.textContent).toBe('发布');
  expect(output.querySelector('b')).toBeNull();
});
