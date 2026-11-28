import { afterEach, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import type { DemoRequest, DemoResult, Selection } from '../shared/types';
import { api } from '../src/api';
import { acceptDemo, demoNeedsRefresh, reconcileDemoSelections, restoreDemo, saveDemo } from '../src/demo-session';

afterEach(() => vi.unstubAllGlobals());

const source = { brief: '做一个智能体首页', messages: [{ role: 'user' as const, content: '做一个智能体首页' }] };
const result: DemoResult = { status: 'ready', message: '页面已生成', pagePlan: { summary: '智能体首页', features: ['工具入口'], layout: '便当网格', visualStyle: '磨砂玻璃', effects: [{ target: '功能卡片', layer: 'border', behavior: '缓慢流动渐变边缘', referenceEntryId: 'gradient', adaptation: '遮罩只显示边缘', preserve: ['玻璃表面'] }], assumptions: [] }, html: '<!doctype html><html><body><button>开始</button></body></html>', developerPrompt: '保留玻璃表面，只叠加卡片渐变边缘。' };
const request: DemoRequest = { task: 'revise_demo', ...source, selections: [], previous: result, changeRequest: '只修改边缘' };
const frame = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;

it('streams readable generation progress before a complete result and sends the original page for revisions', async () => {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start(value) { controller = value; } });
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(stream));
  vi.stubGlobal('fetch', fetchMock);
  let notify!: () => void;
  const received = new Promise<void>(resolve => { notify = resolve; });
  const messages: string[] = [];
  let complete = false;
  const promise = api.demoStream(request, content => { messages.push(content); notify(); }).then(value => { complete = true; return value; });
  const bytes = new TextEncoder().encode(frame({ type: 'message', content: '正在保留玻璃表面' }));
  for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
  await received;
  expect(messages).toEqual(['正在保留玻璃表面']);
  expect(complete).toBe(false);
  controller.enqueue(new TextEncoder().encode(frame({ type: 'result', result })));
  controller.close();
  expect(await promise).toEqual(result);
  expect(fetchMock.mock.calls[0][0]).toBe('/api/demo/stream');
  expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual(request);
});

it('rejects incomplete generation, errors, and malformed ready pages without accepting partial HTML', async () => {
  for (const content of [frame({ type: 'message', content: '生成中' }), frame({ type: 'error', error: '模型连接中断' }), frame({ type: 'result', result: { ...result, html: '', developerPrompt: '' } }), frame({ type: 'result', result: { ...result, pagePlan: { summary: '缺少页面方案' } } })]) {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response(content)));
    await expect(api.demoStream(request, () => {})).rejects.toThrow();
  }
});

it('returns clarification without treating it as a ready page', async () => {
  const clarification: DemoResult = { status: 'needs_clarification', message: '卡片放在哪里？', pagePlan: null, html: '', developerPrompt: '' };
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response(frame({ type: 'result', result: clarification }))));
  expect(await api.demoStream(request, () => {})).toEqual(clarification);
  const saved = acceptDemo(null, result, source);
  expect(acceptDemo(saved, clarification, source)).toBe(saved);
});

it('restores only successful pages belonging to the current draft and increments the revision version', () => {
  const saved = acceptDemo(null, result, source)!;
  expect(saved.version).toBe(1);
  expect(restoreDemo(JSON.stringify(saved), source)).toEqual(saved);
  expect(restoreDemo(JSON.stringify(saved), { ...source, brief: '另一个项目' })).toBeNull();
  expect(restoreDemo(JSON.stringify(saved), { ...source, messages: [{ role: 'user', content: '另一份草稿' }] })).toBeNull();
  expect(restoreDemo('broken', source)).toBeNull();
  expect(acceptDemo(saved, { ...result, html: result.html.replace('开始', '打开工具') }, source)?.version).toBe(2);
});

it('restores an outdated page only within its stable conversation identity', () => {
  const original = { ...source, conversationId: 'conversation-one' };
  const saved = acceptDemo(null, result, original)!;
  const edited = { ...original, brief: '改成课程资料与练习网站' };
  const restored = restoreDemo(JSON.stringify(saved), edited);
  expect(restored?.result).toEqual(result);
  expect(restored?.conversationId).toBe(original.conversationId);
  expect(demoNeedsRefresh(restored, edited)).toBe(true);
  expect(restoreDemo(JSON.stringify(saved), { ...original, conversationId: 'conversation-two' })).toBeNull();
  expect(acceptDemo(saved, result, { ...original, conversationId: 'conversation-two' })?.version).toBe(1);
});

it('binds legacy pages only after their original source matches the target conversation', () => {
  const saved = acceptDemo(null, result, source)!;
  const target = { ...source, conversationId: 'legacy-conversation' };
  expect(restoreDemo(JSON.stringify(saved), target)?.conversationId).toBe(target.conversationId);
  expect(restoreDemo(JSON.stringify(saved), { ...target, brief: '不相关的网站' })).toBeNull();
});

it('reports browser storage failure without claiming the generated page was persisted', () => {
  const saved = acceptDemo(null, result, source)!;
  const storage = { setItem: vi.fn(() => { throw new Error('quota'); }), removeItem: vi.fn() };
  expect(saveDemo(storage, saved)).toBe(false);
  expect(saveDemo(storage, null)).toBe(true);
  expect(storage.removeItem).toHaveBeenCalledOnce();
});

it('removes retired confirmed effects by exact reference, object, and layer without confirming new model references', () => {
  const glass: Selection = { entryId: 'glass', stage: 'style', placement: '首页', target: '功能卡片', layer: 'surface', adjustments: '' };
  const border: Selection = { entryId: 'gradient', stage: 'style', placement: '首页', target: '功能卡片', layer: 'border', adjustments: '' };
  const buttonBorder: Selection = { ...border, target: '开始按钮' };
  const output: DemoResult = { ...result, pagePlan: { ...result.pagePlan!, effects: [{ ...result.pagePlan!.effects[0], target: 'card-tools', selectionTarget: '功能卡片', layer: 'surface', referenceEntryId: 'glass' }, { ...result.pagePlan!.effects[0], target: 'start-button', selectionTarget: '开始按钮' }, { ...result.pagePlan!.effects[0], referenceEntryId: 'new-unconfirmed' }] } };
  expect(reconcileDemoSelections([glass, border, buttonBorder], output)).toEqual([glass, buttonBorder]);
  expect(reconcileDemoSelections([border], result)).toEqual([border]);
  expect(reconcileDemoSelections([glass], { ...result, status: 'needs_clarification', pagePlan: null })).toEqual([glass]);
});

it('keeps an old page after draft edits and detects changes in full user history and scoped selections after refresh', () => {
  const selected: Selection = { entryId: 'glass', stage: 'style', placement: '首页', target: '功能卡片', layer: 'surface', adjustments: '', preserve: ['现有布局'] };
  const draft = { ...source, messages: [...source.messages, { role: 'user', content: '保留原布局' }], selections: [selected] };
  const saved = acceptDemo(null, result, draft)!;
  expect(demoNeedsRefresh(saved, draft)).toBe(false);
  expect(demoNeedsRefresh(saved, { ...draft, messages: [...draft.messages, { role: 'assistant', content: '已生成' }] })).toBe(false);
  const updated = { ...draft, messages: [...draft.messages, { role: 'user', content: '去掉光晕' }] };
  const restored = restoreDemo(JSON.stringify(saved), updated);
  expect(restored?.result).toEqual(result);
  expect(demoNeedsRefresh(restored, updated)).toBe(true);
  for (const changed of [{ ...selected, target: '开始按钮' }, { ...selected, layer: 'border' as const }, { ...selected, adjustments: '变暗一点' }, { ...selected, preserve: ['现有布局', '原有功能'] }]) expect(demoNeedsRefresh(saved, { ...draft, selections: [changed] })).toBe(true);
  const legacy = { ...saved }; delete legacy.generationFingerprint;
  expect(restoreDemo(JSON.stringify(legacy), draft)?.result).toEqual(result);
  expect(demoNeedsRefresh(legacy, draft)).toBe(true);
  expect(demoNeedsRefresh(null, draft)).toBe(false);
});

it('opens and exits the same sandboxed page in native and fallback fullscreen without losing interaction state', async () => {
  const html = '<!doctype html><html><body><button id="operate" onclick="this.textContent=String(++window.count)">0</button><input id="draft"><script>window.count=0;window.mountToken=Math.random()</script></body></html>';
  const fixture = { ...result, html };
  const bundle = await build({ stdin: { contents: `import {createElement} from 'react';import {createRoot} from 'react-dom/client';import DemoWorkspace from './src/DemoWorkspace';const root=createRoot(document.getElementById('root'));window.unmountFixture=()=>root.unmount();root.render(createElement(DemoWorkspace,{saved:${JSON.stringify({ source: 'fixture', version: 1, generatedAt: '2026-11-29', result: fixture })},outdated:false,busy:false,generating:false,stream:'',error:'',clarification:'',canGenerate:true,modelConfigured:true,onGenerate(){},onRevise(){},onRetry(){},onStop(){},onNotice(){}}));`, loader: 'tsx', resolveDir: process.cwd() }, bundle: true, write: false, format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"development"' } });
  const css = await readFile(path.resolve('src/styles.css'));
  const server = createServer((request, response) => {
    if (request.url === '/fixture.js') { response.setHeader('Content-Type', 'text/javascript'); response.end(bundle.outputFiles[0].contents); }
    else if (request.url === '/style.css') { response.setHeader('Content-Type', 'text/css'); response.end(css); }
    else { response.setHeader('Content-Type', 'text/html'); if (request.url === '/embed') response.setHeader('Permissions-Policy', 'fullscreen=()'); response.end(request.url === '/embed' ? '<!doctype html><style>body{margin:0}iframe{border:0;width:100vw;height:100dvh}</style><iframe title="outer-app" src="/" sandbox="allow-scripts allow-same-origin allow-downloads"></iframe>' : '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><div class="app-shell"><div id="root"></div></div><script src="/fixture.js"></script>'); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw Error('Fixture server did not listen');
  const base = `http://127.0.0.1:${address.port}`; const browser = await chromium.launch({ headless: true });
  const evidenceDir = path.resolve('artifacts/demo-fullscreen-20261129'); await mkdir(evidenceDir, { recursive: true }); const checks = [];
  try {
    for (const mode of ['native', 'unsupported-mobile', 'embedded-denied']) {
      const context = await browser.newContext({ viewport: { width: mode === 'unsupported-mobile' ? 390 : 1440, height: mode === 'unsupported-mobile' ? 844 : 1000 } });
      if (mode === 'unsupported-mobile') await context.addInitScript(() => { Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', { configurable: true, value: undefined }); });
      const page = await context.newPage(); await page.goto(base + (mode === 'embedded-denied' ? '/embed' : '/'));
      const host = mode === 'embedded-denied' ? await (await page.locator('iframe[title="outer-app"]').elementHandle())!.contentFrame() : page.mainFrame();
      if (!host) throw Error('No fixture frame');
      const frameElement = host.locator('iframe[title="生成的页面 Demo"]'); await frameElement.waitFor();
      const frame = await (await frameElement.elementHandle())!.contentFrame(); if (!frame) throw Error('No preview frame');
      await frame.locator('#operate').click(); await frame.locator('#draft').fill('保留当前交互'); const token = await frame.evaluate(() => (window as unknown as { mountToken: number }).mountToken);
      expect(await host.getByRole('button', { name: '全屏预览', exact: true }).count()).toBe(1);
      await host.getByRole('button', { name: '全屏预览', exact: true }).click();
      await host.getByRole('button', { name: '退出全屏预览', exact: true }).waitFor();
      if (mode === 'native') await expect.poll(() => host.evaluate(() => document.fullscreenElement?.id)).toBe('generated-page');
      else expect(await host.evaluate(() => document.fullscreenElement)).toBeNull();
      const bounds = await frameElement.boundingBox(); const hostSize = await host.evaluate(() => ({ width: innerWidth, height: innerHeight }));
      expect(bounds!.width).toBeGreaterThanOrEqual(hostSize.width - 4); expect(bounds!.height).toBeGreaterThan(hostSize.height * 0.7);
      expect(await frameElement.getAttribute('sandbox')).toBe('allow-scripts allow-forms allow-downloads');
      expect(await frame.locator('#draft').inputValue()).toBe('保留当前交互'); expect(await frame.evaluate(() => (window as unknown as { mountToken: number }).mountToken)).toBe(token);
      await page.screenshot({ path: path.join(evidenceDir, `${mode}-fullscreen.png`) });
      await frame.locator('#operate').click(); expect(await frame.locator('#operate').innerText()).toBe('2');
      const downloaded = page.waitForEvent('download'); await host.getByRole('button', { name: '下载 HTML', exact: true }).filter({ visible: true }).click(); expect((await downloaded).suggestedFilename()).toContain('.html');
      await host.getByRole('button', { name: '退出全屏预览', exact: true }).click();
      await expect.poll(() => host.evaluate(() => document.fullscreenElement)).toBeNull();
      expect(await frame.locator('#operate').innerText()).toBe('2');
      await host.getByRole('button', { name: '页面方案', exact: true }).click(); await host.getByRole('button', { name: '专业提示词', exact: true }).click(); await host.getByRole('button', { name: '页面预览', exact: true }).click();
      expect(await frame.locator('#draft').inputValue()).toBe('保留当前交互'); expect(await frame.evaluate(() => (window as unknown as { mountToken: number }).mountToken)).toBe(token);
      await host.getByRole('button', { name: '全屏预览', exact: true }).click();
      await host.evaluate(() => (window as unknown as { unmountFixture: () => void }).unmountFixture());
      expect(await host.evaluate(() => document.body.style.overflow)).not.toBe('hidden'); checks.push({ mode, viewport: hostSize, expandedFrame: bounds, sameIframeStatePreserved: true, downloadAvailable: true, cleanupRestored: true, screenshot: `${mode}-fullscreen.png` }); await context.close();
    }
    await writeFile(path.join(evidenceDir, 'verification.json'), JSON.stringify({ verifiedAt: new Date().toISOString(), method: 'real-local-chromium-current-react-component', boundary: 'UI fixture only, no real model generation or whole-site visual acceptance.', componentSha256: createHash('sha256').update(await readFile('src/DemoWorkspace.tsx')).digest('hex'), cssSha256: createHash('sha256').update(css).digest('hex'), passed: true, checks }, null, 2));
  } finally { await browser.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
}, 30_000);
