import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { TextReader, TextWriter, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from '@zip.js/zip.js/lib/zip-core-native.js';
import type { Page } from '@playwright/test';
import { expect, test } from '../support/extension';
import { button, conversationId, openConversation } from '../e2e/integration/conversation';

async function openExport(page: Page) {
  const next = page.context().waitForEvent('page');
  await button(page, '插件设置').click();
  const options = await next;
  await options.getByRole('link', { name: '导出', exact: true }).click();
  return options;
}

const field = (page: Page, name: string) => page.getByLabel(name, { exact: true });

async function downloadText(page: Page) {
  const next = page.waitForEvent('download');
  await button(page, '下载文件').click();
  const download = await next;
  const path = await download.path();
  if (!path) throw Error('Missing download');
  return readFile(path, 'utf8');
}

function history(id: string, count: number) {
  type Node = { id: string; parent: string | null; message: null | { id: string; author: { role: string };
    content: { content_type: string; parts: string[] }; recipient: string; status: string }; children: string[] };
  const mapping: Record<string, Node> = { root: { id: 'root', parent: null, message: null, children: [] } };
  let parent = 'root';
  for (let i = 1; i <= count; i++) {
    for (const role of ['user', 'assistant']) {
      const key = role + '-' + i;
      mapping[parent]!.children.push(key);
      mapping[key] = { id: key, parent, children: [], message: { id: key, author: { role },
        content: { content_type: 'text', parts: [(role === 'user' ? '问题' : '回答') + ' ' + i] }, recipient: 'all', status: 'finished_successfully' } };
      parent = key;
    }
  }
  return { id, title: '远程会话', mapping, current_node: parent };
}

test('the installed extension lists paginated and archived chats and exports six question-answer pairs from an unindexed chat', async ({ page }) => {
  const local = conversationId(), remote = conversationId(), archived = conversationId(), inProject = conversationId();
  await openConversation(page, local);
  const offsets = new Set<number>();
  await page.route('https://chatgpt.com/api/auth/session', route => route.fulfill({ json: { accessToken: 'isolated-test' } }));
  await page.route('https://chatgpt.com/backend-api/gizmos/snorlax/sidebar*', route =>
    route.fulfill({ json: { items: [{ gizmo: { gizmo: { id: 'g-p-release' } } }], cursor: null } }));
  await page.route('https://chatgpt.com/backend-api/gizmos/g-p-release/conversations?*', route =>
    route.fulfill({ json: { items: [{ id: inProject, title: '项目内的会话' }], cursor: null } }));
  await page.route('https://chatgpt.com/backend-api/conversations?*', route => {
    const params = new URL(route.request().url()).searchParams;
    const offset = Number(params.get('offset') ?? 0);
    const isArchive = params.get('is_archived') === 'true';
    if (!isArchive) offsets.add(offset);
    const all = isArchive ? [{ id: archived, title: '已归档对话' }] : [
      ...Array.from({ length: 128 }, (_, i) => ({ id: 'catalog-' + i, title: '同名会话' })),
      { id: remote, title: '较早的一段问答' },
    ];
    const limit = Math.min(37, Number(params.get('limit') ?? 28));
    return route.fulfill({ json: { items: all.slice(offset, offset + limit), total: all.length, offset, limit } });
  });
  let allowRead = true;
  await page.route('https://chatgpt.com/backend-api/conversation/' + remote, route =>
    allowRead ? route.fulfill({ json: history(remote, 6) }) : route.fulfill({ status: 403, body: 'Forbidden' }));
  const options = await openExport(page);
  try {
    const target = field(options, '导出会话');
    await expect(target.locator('option[value="' + remote + '"]')).toHaveCount(1);
    await expect(target.locator('option[value="' + archived + '"]')).toHaveCount(1);
    await expect(target.locator('option[value="' + inProject + '"]')).toHaveCount(1);
    expect(offsets.size).toBeGreaterThan(1);
    await field(options, '搜索对话').fill('较早的一段');
    await target.selectOption(remote);
    await expect(field(options, '导出范围')).toHaveValue('conversation');
    const text = await downloadText(options);
    expect(text.match(/^## 第 \d+ 条 · 用户$/gmu)).toHaveLength(6);
    expect(text.match(/^## 第 \d+ 条 · AI$/gmu)).toHaveLength(6);
    expect(text).toContain('回答 6');
    await field(options, '文件格式').selectOption('json');
    const json = JSON.parse(await downloadText(options));
    expect(json.history).toMatchObject({ source: 'account', userCount: 6, assistantCount: 6 });
    expect(json.entries.map((row: { text: string }) => row.text))
      .toEqual(Array.from({ length: 6 }, (_, i) => ['问题 ' + (i + 1), '回答 ' + (i + 1)]).flat());
    await field(options, '文件格式').selectOption('html');
    expect((await downloadText(options)).match(/<article>/gu)).toHaveLength(12);
    allowRead = false;
    let downloads = 0;
    options.on('download', () => downloads++);
    await button(options, '下载文件').click();
    await expect(options.getByRole('status').filter({ hasText: /^完整对话读取失败/ })).toBeVisible();
    expect(downloads).toBe(0);
    await options.getByRole('link', { name: '数据管理', exact: true }).click();
    await field(options, '目标对话').selectOption(archived);
    await expect(button(options, '清理当前对话索引')).toBeDisabled();
  } finally { await options.close(); }
});

test('an official-format archive stays selectable across sections and restores answers when the account is offline', async ({ page }) => {
  await openConversation(page, conversationId());
  const options = await openExport(page);
  const old = conversationId();
  try {
    const files = [history(conversationId(), 1), history(old, 6)].map((chat, i) => ({
      name: 'conversations-00' + i + '.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify([chat])),
    }));
    await options.getByText('从官方导出文件读取', { exact: true }).click();
    await field(options, '选择官方导出 ZIP 或 JSON').setInputFiles(files);
    await field(options, '导出会话').selectOption(old);
    await field(options, '文件格式').selectOption('json');
    const json = JSON.parse(await downloadText(options));
    expect(json.history).toMatchObject({ source: 'archive', userCount: 6, assistantCount: 6 });
    expect(json.entries.at(-1).text).toBe('回答 6');
    await options.getByRole('link', { name: '数据管理', exact: true }).click();
    await field(options, '目标对话').selectOption(old);
    await expect(button(options, '清理当前对话索引')).toBeDisabled();
  } finally { await options.close(); }
});

test('keeps account and local targets across moving totals and a denied project, then exports an unlisted chat by link', async ({ page }) => {
  const local = conversationId(), early = conversationId(), shared = conversationId(), older = conversationId(), linked = conversationId();
  await openConversation(page, local);
  await page.route('https://chatgpt.com/api/auth/session', route => route.fulfill({ json: { accessToken: 'test-session' } }));
  await page.route('https://chatgpt.com/backend-api/conversations?*', route => {
    const params = new URL(route.request().url()).searchParams;
    const offset = Number(params.get('offset'));
    const archived = params.get('is_archived') === 'true';
    const rows = archived ? [] : offset === 0 ? [early, shared] : [shared, older];
    return route.fulfill({ json: { items: rows.map(id => ({ id, title: id })), offset, limit: 2,
      total: archived || offset > 0 ? 91 : 93, has_more: !archived && offset === 0 } });
  });
  await page.route('https://chatgpt.com/backend-api/gizmos/snorlax/sidebar*', route => route.fulfill({ json: {
    items: [{ gizmo: { gizmo: { id: 'g-p-unavailable', name: '受限项目' } } }], cursor: null } }));
  await page.route('https://chatgpt.com/backend-api/gizmos/g-p-unavailable/conversations?*', route => route.fulfill({ status: 403 }));
  let reads = 0;
  await page.route('https://chatgpt.com/backend-api/conversation/' + linked, route => {
    reads++;
    return route.fulfill({ json: history(linked, 6) });
  });
  const options = await openExport(page);
  try {
    const picker = field(options, '导出会话');
    for (const id of [early, older, local, shared]) await expect(picker.locator('option[value="' + id + '"]')).toHaveCount(1);
    await expect(options.getByRole('status').filter({ hasText: /账号已找到.*部分目录/u })).toBeVisible();
    await expect(picker.locator('option[value="' + linked + '"]')).toHaveCount(0);
    await options.getByText('通过 ChatGPT 对话链接选择', { exact: true }).click();
    await field(options, 'ChatGPT 对话链接').fill('https://chatgpt.com/c/' + linked);
    await button(options, '验证并选择对话').click();
    await expect(picker).toHaveValue(linked);
    await field(options, '文件格式').selectOption('json');
    const doc = JSON.parse(await downloadText(options));
    expect(doc.conversation.conversationId).toBe(linked);
    expect(doc.history).toMatchObject({ userCount: 6, assistantCount: 6 });
    expect(doc.entries.at(-1).text).toBe('回答 6');
    expect(reads).toBe(1);
  } finally { await options.close(); }
});

test('downloads the public Seoul archive with each original question and response intact', async ({ page }) => {
  const sample = process.env.TURNMAP_QA_SEOUL;
  test.skip(!sample, 'Enable with the pinned public archive specified in docs/TEST_PLAN.md.');
  const raw = JSON.parse(await readFile(sample!, 'utf8'));
  const expected = ['bbb2131f-0bfa-4467-9782-b2e4b7bbcf57', 'e58a766b-0b78-49ff-bfaf-fee6be2689ba']
    .map(id => [id, raw.mapping[id].message.author.role, raw.mapping[id].message.content.parts.join('\n')]);
  await openConversation(page, conversationId());
  const options = await openExport(page);
  try {
    await options.getByText('从官方导出文件读取', { exact: true }).click();
    await field(options, '选择官方导出 ZIP 或 JSON').setInputFiles(sample!);
    await field(options, '导出会话').selectOption(raw.id);
    await field(options, '文件格式').selectOption('json');
    const doc = JSON.parse(await downloadText(options));
    expect(doc.entries.map((row: { target: { messageId: string }; role: string; text: string }) =>
      [row.target.messageId, row.role, row.text])).toEqual(expected);
    expect(doc.history).toMatchObject({ source: 'archive', userCount: 1, assistantCount: 1 });
  } finally { await options.close(); }
});

interface BundleManifest {
  requested: number;
  succeeded: number;
  failed: number;
  files: { conversationId: string; path: string; source: string; userCount: number; assistantCount: number }[];
  failures: { conversationId: string; reason: string }[];
}

async function downloadBundle(page: Page, path: string) {
  const received = page.waitForEvent('download');
  await button(page, '下载 ZIP').click();
  const download = await received;
  expect(download.suggestedFilename()).toMatch(/\.zip$/u);
  await download.saveAs(path);
  const archive = new ZipReader(new Uint8ArrayReader(await readFile(path)), { useWebWorkers: false });
  try {
    const contents = new Map<string, string>();
    for (const entry of await archive.getEntries()) {
      if (!entry.directory) {
        expect(contents.has(entry.filename)).toBe(false);
        contents.set(entry.filename, await entry.getData(new TextWriter(), { checkSignature: true }));
      }
    }
    const manifest = JSON.parse(contents.get('manifest.json')!) as BundleManifest;
    return { contents, manifest };
  } finally { await archive.close(); }
}

test('manually selects across filters and downloads every conversation in one ZIP even with a filter active', async ({ page }, info) => {
  test.setTimeout(90_000);
  const local = conversationId(), first = conversationId(), second = conversationId(), broken = conversationId();
  const more = Array.from({ length: 103 }, (_, i) => history('batch-' + first + '-' + i, 1));
  const chats = [history(first, 2), history(second, 3), ...more, { ...history(broken, 1), current_node: 'missing' }];
  await openConversation(page, local);
  await page.route('https://chatgpt.com/api/auth/session', route => route.fulfill({ json: { accessToken: 'isolated-test' } }));
  await page.route('https://chatgpt.com/backend-api/conversations?*', route => route.fulfill({ json: { items: [], total: 0, offset: 0 } }));
  await page.route('https://chatgpt.com/backend-api/gizmos/snorlax/sidebar*', route => route.fulfill({ json: { items: [], cursor: null } }));
  await page.route('https://chatgpt.com/backend-api/conversation/**', route => route.fulfill({ status: 403, body: 'Unavailable' }));
  const options = await openExport(page);
  try {
    await options.getByText('从官方导出文件读取', { exact: true }).click();
    await field(options, '选择官方导出 ZIP 或 JSON').setInputFiles({
      name: 'conversations.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(chats)),
    });
    await field(options, '导出方式').selectOption('batch');
    await field(options, '文件格式').selectOption('json');
    const search = field(options, '搜索对话');
    const checkbox = (id: string) => options.getByRole('checkbox', { name: '选择对话 ' + id, exact: true });
    await search.fill(second);
    await checkbox(second).check();
    await search.fill(first);
    await checkbox(first).check();
    const manual = await downloadBundle(options, info.outputPath('manual-selection.zip'));
    expect(manual.manifest).toMatchObject({ requested: 2, succeeded: 2, failed: 0, failures: [] });
    expect(manual.contents.size).toBe(3);
    for (const [id, pairs] of [[first, 2], [second, 3]] as const) {
      const row = manual.manifest.files.find(item => item.conversationId === id)!;
      expect(row).toMatchObject({ source: 'archive', userCount: pairs, assistantCount: pairs });
      const doc = JSON.parse(manual.contents.get(row.path)!);
      expect(doc.entries.map((entry: { role: string; text: string }) => [entry.role, entry.text]))
        .toEqual(Array.from({ length: pairs }, (_, i) => [['user', '问题 ' + (i + 1)], ['assistant', '回答 ' + (i + 1)]]).flat());
    }
    await button(options, '取消全选').click();
    await expect(button(options, '下载 ZIP')).toBeDisabled();
    await search.fill(second);
    await button(options, '全选全部对话').click();
    const all = await downloadBundle(options, info.outputPath('select-all.zip'));
    expect(all.manifest.requested).toBeGreaterThanOrEqual(chats.length);
    expect(all.manifest.requested).toBe(all.manifest.succeeded + all.manifest.failed);
    expect(all.manifest.succeeded).toBe(chats.length - 1);
    expect(all.contents.size).toBe(all.manifest.succeeded + 1);
    expect(new Set(all.manifest.files.map(item => item.conversationId))).toEqual(new Set(chats.slice(0, -1).map(chat => chat.id)));
    expect(all.manifest.failures).toContainEqual(expect.objectContaining({ conversationId: broken, reason: expect.stringMatching(/完整/u) }));
    await expect(options.getByText('未能导出的对话', { exact: false }).first()).toBeVisible();
  } finally { await options.close(); }
});

test('downloads six published archives in one ZIP with all 26 public messages identical to the originals', async ({ page }, info) => {
  const directory = process.env.TURNMAP_QA_ARCHIVES;
  test.skip(!directory, 'Enable with the six pinned public archives in docs/TEST_PLAN.md.');
  // Independently identified visible message IDs in the published originals, in reading order.
  const sampleIds = {
    'amazon-nova-model-strengths': 'aaa2ca2a-ef54-4f8a-b7a7-4c02d8b9800a 80d7198d-8c71-47a5-9d53-b642cf09cfca',
    'csv-data-analysis-insights': 'aaa21def-3817-4c11-b329-9ab9d42f15fa 8428fe04-2743-4211-9632-3059b53f48fe',
    'india-map-with-khargone': [
      'aaa2044e-aa11-4e49-aa53-e1b2e041efb5 41ab57b3-d8d2-47b0-b4ae-aff5b817dc36',
      'aaa2cb78-98fd-4790-9ac6-c5933ee61cb0 e8c11e88-a5a3-4a11-9a6f-607733ee444b',
      'aaa2d759-fd16-4deb-a1cc-bb4ac2d095cb e32577fc-1ba6-4b05-94c2-58cb97becb9e',
      'aaa28566-e424-45a0-a973-5cc943bfbbb2 21050404-10e1-409c-ac23-9ff904b3d371',
      'aaa2baf7-0c35-4653-b84c-96833f3ae7bb b4b5b823-8f96-4ef9-94d1-ecee39d1f9e6',
      'aaa2dda8-335e-40f7-8fd6-dbae34d9b219 8a1b492e-2edc-4e8e-a796-ac7e49dfe1a5',
      'aaa21ebb-4ef9-469c-a75e-e467b6d51ae1 ad3e264f-fb8d-4e3d-9390-cd8b521dbdb8',
    ].join(' '),
    'karunanidhi-political-family-overview': 'bbb211a6-012a-46cb-9993-e9b7a12cce07 3744e19e-455e-44b8-ad27-49d4f60ca267',
    'node-js-network-libraries': 'aaa2ab19-2cbd-4743-ab67-5bf8a9e24e16 df6cc4fe-ee9e-429b-bc9d-e2be31072853 ' +
      'aaa2b7b6-a10c-4e72-a376-9306b83a6283 c4954b10-dcb5-4ea0-af0e-11dcc905fc05',
    'seoul-weather-early-october': 'bbb2131f-0bfa-4467-9782-b2e4b7bbcf57 e58a766b-0b78-49ff-bfaf-fee6be2689ba',
  };
  await openConversation(page, conversationId());
  const options = await openExport(page);
  try {
    await options.getByText('从官方导出文件读取', { exact: true }).click();
    const inner = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
    for (const [i, name] of Object.keys(sampleIds).entries()) {
      const raw = await readFile(join(directory!, name + '.json'), 'utf8');
      await inner.add('part/conversations-' + String(i).padStart(3, '0') + '.json', new TextReader('[' + raw + ']'));
    }
    const outer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
    await outer.add('Conversations__part-001.zip', new Uint8ArrayReader(await inner.close()));
    await outer.add('user.json', new TextReader('{}'));
    await field(options, '选择官方导出 ZIP 或 JSON').setInputFiles({
      name: 'ChatGPT-export.zip', mimeType: 'application/zip', buffer: Buffer.from(await outer.close()),
    });
    await field(options, '导出方式').selectOption('batch');
    await field(options, '文件格式').selectOption('json');
    const expected = new Map<string, string[][]>();
    for (const [name, ids] of Object.entries(sampleIds)) {
      const raw = JSON.parse(await readFile(join(directory!, name + '.json'), 'utf8'));
      const messages = ids.split(' ').map(id => {
        const message = raw.mapping[id].message;
        return [id, message.author.role, message.content.parts.join('\n')];
      });
      expected.set(raw.id, messages);
      await field(options, '搜索对话').fill(raw.id);
      await options.getByRole('checkbox', { name: '选择对话 ' + raw.id, exact: true }).check();
    }
    const { manifest, contents } = await downloadBundle(options, info.outputPath('published-archives.zip'));
    expect(manifest).toMatchObject({ requested: 6, succeeded: 6, failed: 0 });
    expect(contents.size).toBe(7);
    expect(manifest.files.reduce((n, item) => n + item.userCount, 0)).toBe(13);
    expect(manifest.files.reduce((n, item) => n + item.assistantCount, 0)).toBe(13);
    for (const row of manifest.files) {
      const doc = JSON.parse(contents.get(row.path)!);
      expect(row.source).toBe('archive');
      expect(doc.entries.map((entry: { target: { messageId: string }; role: string; text: string }) =>
        [entry.target.messageId, entry.role, entry.text])).toEqual(expected.get(row.conversationId));
    }
  } finally { await options.close(); }
});

test('cancelling an in-flight account export prevents a late ZIP and leaves the selection available to retry', async ({ page }, info) => {
  const remote = conversationId();
  await openConversation(page, conversationId());
  await page.route('https://chatgpt.com/api/auth/session', route => route.fulfill({ json: { accessToken: 'isolated-test' } }));
  await page.route('https://chatgpt.com/backend-api/gizmos/snorlax/sidebar*', route => route.fulfill({ json: { items: [] } }));
  await page.route('https://chatgpt.com/backend-api/conversations?*', route => {
    const archived = new URL(route.request().url()).searchParams.get('is_archived') === 'true';
    return route.fulfill({ json: { items: archived ? [] : [{ id: remote, title: '稍后重试的对话' }], total: archived ? 0 : 1 } });
  });
  let release!: () => void;
  const holdResponse = new Promise<void>(resolve => { release = resolve; });
  const detailUrl = 'https://chatgpt.com/backend-api/conversation/' + remote;
  let attempts = 0;
  await page.route(detailUrl, async route => {
    if (++attempts === 1) await holdResponse;
    await route.fulfill({ json: history(remote, 2) });
  });
  const options = await openExport(page);
  let downloads = 0;
  options.on('download', () => downloads++);
  try {
    await field(options, '导出方式').selectOption('batch');
    await field(options, '搜索对话').fill(remote);
    const choice = options.getByRole('checkbox', { name: '选择对话 ' + remote, exact: true });
    await choice.check();
    const started = page.waitForRequest(detailUrl);
    await button(options, '下载 ZIP').click();
    await started;
    await expect(options.getByRole('progressbar', { name: '打包进度' })).toBeVisible();
    await button(options, '取消打包').click();
    await expect(options.getByText('已取消打包。', { exact: true })).toBeVisible();
    await expect(choice).toBeChecked();
    release();
    const retry = await downloadBundle(options, info.outputPath('retry.zip'));
    expect(retry.manifest).toMatchObject({ requested: 1, succeeded: 1, failed: 0 });
    expect(downloads).toBe(1);
    expect(attempts).toBe(2);
  } finally { release(); await options.close(); }
});
