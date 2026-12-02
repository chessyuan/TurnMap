import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect } from '../../support/extension';

export const question = '怎样验证这次发布？';
export const secondQuestion = '谁负责复核？';
export const heading = '验收清单';
export const conversationId = () => 'turnmap-qa-' + randomUUID();
export const url = (id: string) => 'https://chatgpt.com/c/' + id;
export const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
export const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true });

function message(id: string, role: 'user' | 'assistant', position: number, body: string) {
  return '<article aria-posinset="' + position + '" aria-setsize="3"><div data-message-author-role="' + role +
    '" data-message-id="' + id + '"><div class="markdown">' + body + '</div></div></article>';
}

export const firstArticle = message('q1', 'user', 1, '<p>' + question + '</p>');
export const laterArticles = message('a1', 'assistant', 2, '<p>发布计划。</p><h2>' + heading + '</h2><p>约定回滚阈值后开始验证。</p>' +
    '<h3>' + heading + '</h3><p>逐项核对日志和容量。</p>') +
  message('q2', 'user', 3, '<p>' + secondQuestion + '</p>');
export const articles = firstArticle + laterArticles;

export async function openConversation(page: Page, id: string, initialArticles = articles) {
  await page.route('https://chatgpt.com/**', route => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: '<!doctype html><html lang="zh"><meta charset="utf-8"><title>发布验收</title>' +
      '<style>*{box-sizing:border-box}body{margin:0}#feed{height:90vh;overflow:auto;overflow-anchor:none}' +
      'article{padding:0 20px}p{margin:0;padding-top:20px;min-height:68vh}h2,h3{margin:0;padding:8px 0}</style>' +
      '<main><div id="feed" role="feed">' + initialArticles + '</div></main></html>',
  }));
  await page.goto(url(id));
  await button(page, '打开对话导航').click();
}

export async function openHeadings(page: Page) {
  await page.locator('#feed').evaluate(el => { el.scrollTop = 0; });
  await tab(page, '目录').click();
  const body = page.getByRole('tabpanel');
  const questionToggle = body.getByRole('button', { name: '展开 ' + question, exact: true });
  await expect(button(page, '定位到 ' + question)).toHaveAttribute('aria-current', 'location');
  if (await questionToggle.count()) await questionToggle.click();
  await expect(body.getByRole('button', { name: /^定位到 发布计划/ })).toBeVisible();
  const answerToggle = body.getByRole('button', { name: /^展开 发布计划/ });
  if (await answerToggle.count()) await answerToggle.click();
  await expect(button(page, '定位到 ' + heading).first()).toBeVisible();
  const h2Toggle = button(page, '展开 ' + heading);
  if (await h2Toggle.count()) await h2Toggle.click();
  const jumps = button(page, '定位到 ' + heading);
  await expect(jumps).toHaveCount(2);
  return jumps;
}
