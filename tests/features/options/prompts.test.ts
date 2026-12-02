// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import type { FeatureDataService, PromptTemplate } from '../../../src/shared';
import { mountPrompts } from '../../../src/content/ui/prompts';

const ok = <T>(value: T) => ({ ok: true as const, value });
function library() {
  const previous: PromptTemplate = { id: 'legacy', title: '摘要', body: '读取原稿', createdAt: 1, updatedAt: 1 };
  const rows = new Map([[previous.id, previous]]);
  let clock = 1;
  const data = {
    listProfileTemplates: vi.fn<FeatureDataService['listProfileTemplates']>(async () => ok([...rows.values()])),
    saveProfileTemplate: vi.fn<FeatureDataService['saveProfileTemplate']>(async draft => {
      const old = rows.get(draft.id);
      if ((old?.updatedAt ?? null) !== draft.expectedUpdatedAt) {
        return { ok: false, error: { code: 'ORDER_CONFLICT', message: 'revision changed' } };
      }
      const value = { id: draft.id, title: draft.title, body: draft.body, category: draft.category,
        updatedAt: ++clock, createdAt: old?.createdAt ?? clock };
      rows.set(value.id, value);
      return ok(value);
    }),
    removeProfileTemplate: vi.fn<FeatureDataService['removeProfileTemplate']>(async (id, revision) => {
      if (rows.get(id)?.updatedAt !== revision) return { ok: false, error: { code: 'ORDER_CONFLICT', message: 'revision changed' } };
      rows.delete(id);
      return ok(undefined);
    }),
  };
  return { data, rows, previous };
}

const button = (name: string, within: ParentNode = document) =>
  [...within.querySelectorAll('button')].find(control => control.textContent === name)!;
const input = (name: string) => document.querySelector<HTMLInputElement>('[aria-label="' + name + '"]')!;
const card = (name: string) => document.querySelector<HTMLElement>('article[aria-label="' + name + '"]')!;
afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); });

it('creates, searches and filters personal templates and copies their full original text', async () => {
  const { rows, data } = library();
  const ctrl = new AbortController();
  mountPrompts(document.body, data, ctrl.signal);
  await vi.waitFor(() => expect(card('摘要')).toBeTruthy());
  expect(card('摘要').textContent).toContain('未分类');
  button('新建提示词').click();
  input('标题').value = '测试计划';
  input('正文').value = '<b>第一步</b>\n  保留缩进';
  input('分类').value = '研发';
  button('保存提示词').click();
  await vi.waitFor(() => expect(card('测试计划')).toBeTruthy());
  await vi.waitFor(() => expect(button('编辑', card('测试计划')).disabled).toBe(false));
  expect(data.saveProfileTemplate.mock.calls[0]![0]).toMatchObject({ category: '研发', expectedUpdatedAt: null });
  expect(rows.size).toBe(2);
  expect(card('测试计划').querySelector('b')).toBeNull();
  button('编辑', card('测试计划')).click();
  input('分类').value = '开发';
  button('保存提示词').click();
  await vi.waitFor(() => expect(card('测试计划').textContent).toContain('开发'));
  input('搜索提示词').value = '缩进';
  input('搜索提示词').dispatchEvent(new Event('input'));
  expect(document.querySelectorAll('article')).toHaveLength(1);
  const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
  button('复制', card('测试计划')).click();
  await vi.waitFor(() => expect(write).toHaveBeenCalledWith('<b>第一步</b>\n  保留缩进'));
  input('筛选分类').value = 'none';
  input('筛选分类').dispatchEvent(new Event('change'));
  expect(document.body.textContent).toContain('没有匹配的提示词');
  input('搜索提示词').value = '';
  input('搜索提示词').dispatchEvent(new Event('input'));
  expect(card('摘要')).toBeTruthy();
  ctrl.abort();
});

it('retains an edited draft on conflict, reloads the latest row, and confirms deletion of that revision', async () => {
  const { rows, data, previous } = library();
  const ctrl = new AbortController();
  mountPrompts(document.body, data, ctrl.signal);
  await vi.waitFor(() => expect(card('摘要')).toBeTruthy());
  button('编辑', card('摘要')).click();
  input('正文').value = '保留这个草稿';
  rows.set(previous.id, { ...previous, updatedAt: 3, body: '其他窗口修改的正文' });
  button('保存提示词').click();
  await vi.waitFor(() => expect(document.body.textContent).toContain('内容已在其他窗口更新'));
  expect(input('正文').value).toBe('保留这个草稿');
  expect(rows.get(previous.id)?.body).toBe('其他窗口修改的正文');
  button('放弃草稿，载入最新版本').click();
  expect(input('正文').value).toBe('其他窗口修改的正文');
  button('取消编辑').click();
  button('删除', card('摘要')).click();
  button('取消删除', card('摘要')).click();
  expect(data.removeProfileTemplate).not.toHaveBeenCalled();
  button('删除', card('摘要')).click();
  button('确认删除', card('摘要')).click();
  await vi.waitFor(() => expect(card('摘要')).toBeNull());
  expect(data.removeProfileTemplate).toHaveBeenCalledWith(previous.id, 3, ctrl.signal);
  ctrl.abort();
});
