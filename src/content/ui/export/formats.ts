import type { ExportDocument, ExportEntry } from './document';
import type { Bookmark } from '../../../shared';

export type ExportFormat = 'markdown' | 'json' | 'html';
const labels = { conversation: '已收录的整段对话', bookmarks: '收藏节点', topics: '主题', search: '搜索结果' };
const html = (text: string) => text.replace(/[&<>"']/gu, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
const line = (text: string) => text.replace(/[\r\n]+/gu, ' ');
const md = (text: string) => html(line(text)).replace(/([\\*_[\]#|])/gu, '\\$1');

function entryTitle(entry: ExportEntry) {
  const role = entry.role === 'user' ? '用户' : entry.role === 'assistant' ? 'AI' : '已保存节点';
  return [entry.ordinal === null ? entry.target.messageId : '第 ' + entry.ordinal + ' 条',
    role, entry.heading?.text ?? entry.target.headingId].filter(Boolean).join(' · ');
}

function scopeTitle(doc: ExportDocument) {
  if (doc.history) return '完整对话 · 当前分支';
  return doc.scope.kind === 'search' ? '搜索结果 · ' + doc.scope.text +
    (doc.scope.role ? ' · ' + (doc.scope.role === 'user' ? '用户' : 'AI') : '') : labels[doc.scope.kind];
}

function exportStamp(doc: ExportDocument) {
  return '导出时间 ' + doc.exportedAt + (doc.coverage ? ' · 本地索引修订 ' + doc.coverage.revision : '');
}

function topicLine(doc: ExportDocument, ids: readonly string[]) {
  const ordinals = new Map(doc.entries.map(entry => [entry.target.messageId, entry.ordinal]));
  return ids.map(id => ordinals.get(id) ? '第 ' + ordinals.get(id) + ' 条' : id).join('、');
}

function bookmarkLine(entries: ReadonlyMap<string, ExportEntry>, mark: Bookmark) {
  const entry = entries.get(mark.messageId);
  const heading = mark.headingId === undefined ? '' : entry?.headings?.find(h => h.id === mark.headingId)?.text ?? mark.headingId;
  return [entry ? entryTitle(entry) : mark.messageId, heading, mark.note,
    mark.tags?.length ? '标签 ' + mark.tags.join('、') : ''].filter(Boolean).join(' · ');
}

function allBookmarkLines(doc: ExportDocument) {
  if (doc.scope.kind !== 'conversation') return [];
  const entries = new Map(doc.entries.map(entry => [entry.target.messageId, entry]));
  return doc.bookmarks.map(mark => bookmarkLine(entries, mark));
}

function markdown(doc: ExportDocument) {
  const rows = ['# ' + md(doc.conversation.title || 'TurnMap 对话'), '', md(scopeTitle(doc)), '',
    exportStamp(doc), '', '**数据完整性**　' + doc.completeness];
  for (const topic of doc.topics) rows.push('', '## 主题 · ' + md(topic.title), '', md(topicLine(doc, topic.messageIds) || '空主题'));
  const bookmarks = allBookmarkLines(doc);
  if (bookmarks.length) rows.push('', '## 收藏', '', ...bookmarks.map(text => '- ' + md(text)));
  for (const entry of doc.entries) {
    rows.push('', '## ' + md(entryTitle(entry)), '');
    if (entry.bookmark?.note) rows.push('备注　' + md(entry.bookmark.note), '');
    if (entry.bookmark?.tags?.length) rows.push('标签　' + entry.bookmark.tags.map(md).join('、'), '');
    if (entry.hit) rows.push('匹配摘要　' + md(entry.hit.excerpt), '');
    if (entry.state === 'streaming') rows.push('观测时仍在生成。', '');
    rows.push(entry.text ?? '此目标的正文尚未收录或标题已改变。');
  }
  return rows.join('\n') + '\n';
}

function htmlDocument(doc: ExportDocument) {
  const title = html(doc.conversation.title || 'TurnMap 对话');
  const blocks = ['<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; style-src &#39;unsafe-inline&#39;">',
    '<title>' + title + '</title><style>html{color-scheme:light dark}body{font:16px/1.65 system-ui,sans-serif;max-width:54rem;margin:auto;padding:2rem 1rem;overflow-wrap:anywhere}article{border-top:1px solid #8886;padding-block:1rem}.body{white-space:pre-wrap}small{opacity:.75}h1,h2{line-height:1.25}</style></head><body>',
    '<h1>' + title + '</h1><p>' + html(scopeTitle(doc)) + '</p><small>' + html(exportStamp(doc)) +
      '</small><p><strong>数据完整性</strong>　' + html(doc.completeness) + '</p>'];
  for (const topic of doc.topics) {
    blocks.push('<section><h2>主题 · ' + html(topic.title) + '</h2><p>' + html(topicLine(doc, topic.messageIds) || '空主题') + '</p></section>');
  }
  const bookmarks = allBookmarkLines(doc);
  if (bookmarks.length) blocks.push('<section><h2>收藏</h2><ul>' +
    bookmarks.map(text => '<li>' + html(text) + '</li>').join('') + '</ul></section>');
  for (const entry of doc.entries) {
    blocks.push('<article><h2>' + html(entryTitle(entry)) + '</h2>');
    if (entry.bookmark?.note) blocks.push('<p>备注　' + html(entry.bookmark.note) + '</p>');
    if (entry.bookmark?.tags?.length) blocks.push('<p>标签　' + html(entry.bookmark.tags.join('、')) + '</p>');
    if (entry.hit) blocks.push('<p>匹配摘要　' + html(entry.hit.excerpt) + '</p>');
    if (entry.state === 'streaming') blocks.push('<p>观测时仍在生成。</p>');
    blocks.push('<div class="body">' + html(entry.text ?? '此目标的正文尚未收录或标题已改变。') + '</div></article>');
  }
  return blocks.join('\n') + '</body></html>\n';
}

export function serializeExport(doc: ExportDocument, format: ExportFormat) {
  const suffix = format === 'markdown' ? 'md' : format;
  const type = format === 'markdown' ? 'text/markdown' : format === 'json' ? 'application/json' : 'text/html';
  const source = format === 'json' ? JSON.stringify(doc, null, 2) + '\n' : format === 'html' ? htmlDocument(doc) : markdown(doc);
  const base = (doc.conversation.title || doc.conversation.conversationId).replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/gu, '-').slice(0, 72).replace(/[. ]+$/u, '');
  const label = doc.scope.kind === 'conversation' && !doc.history ? 'indexed' : doc.scope.kind;
  return { filename: 'TurnMap-' + (base || '对话') + '-' + label + '.' + suffix, type: type + ';charset=utf-8', source };
}
