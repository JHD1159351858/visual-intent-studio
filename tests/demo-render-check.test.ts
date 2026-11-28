import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { secureHtml } from '../server/demo';

it('opens generated content at both sizes, detects real browser faults and leaves the workbench untouched', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    // A local HTTPS origin also supplies the browser crypto API used by the workbench.
    await page.route('https://workbench.test/', route => route.fulfill({ body: '<body>workbench</body>', contentType: 'text/html' }));
    await page.goto('https://workbench.test/');
    const source = await readFile('src/demo-render-check.ts', 'utf8');
    const script = ts.transpile(source, { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }).replace('export async function', 'async function');
    await page.addScriptTag({ content: script });
    const check = (html: string) => page.evaluate(html => (window as any).inspectGeneratedPage(html, new AbortController().signal), html);
    const template = (body: string) => secureHtml('<!doctype html><html><head></head><body>' + body + '</body></html>');
    expect(await check(template('<main>试听和跟敲</main>'))).toEqual([]);
    const errors = await check(template('<main style="width:840px">内容</main><script>throw new Error("missing track")</script>'));
    expect(errors).toEqual(expect.arrayContaining([expect.stringContaining('390px：页面宽出视口'), expect.stringContaining('1440px：页面脚本运行出错')]));
    expect(await page.locator('iframe').count()).toBe(0);
  } finally { await browser.close(); }
}, 20000);
