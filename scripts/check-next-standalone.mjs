import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';

const root = process.cwd();
const standalone = path.join(root, '.next/standalone');
const skillFiles = ['SKILL.md', 'references/interaction.md', 'references/review.md'];
const skillText = await Promise.all(skillFiles.map(file => readFile(path.join(root, 'skills/frontend-design', file), 'utf8')));
const output = path.join(root, 'artifacts/next-migration-20261025');
const base = 'http://127.0.0.1:5185';
const reasoning = 'PRIVATE_REASONING_FIXTURE_DO_NOT_EXPOSE';
const architecturePrivateMarker = 'PRIVATE_TASK_ARCHITECTURE_FIXTURE_DO_NOT_EXPOSE';
const stylePrivateMarker = 'PRIVATE_VISUAL_DIRECTION_FIXTURE_DO_NOT_EXPOSE';
const taskArchitecture = {
  learningActions: ['输入课程问题', '对照资料与答案来源'],
  structureCandidates: ['资料与问题共享工作区', '资料阅读与问题分视图'], chosenStructure: '资料与问题共享工作区',
  choiceReason: `当前问题和资料对照共享上下文。${architecturePrivateMarker}`,
  taskViews: [{ name: '课程资料问答', task: '从资料中理解问题并核对来源', workspace: '输入、答案与可展开出处组成稳定工作区', interaction: '输入问题后查看对应答案和资料', motion: '资料关系可变化，输入与阅读保持稳定', support: '解释随当前答案展开' }],
};
const style = { direction: '浅色资料图谱与稳定阅读面的课程工作界面', alternatives: ['以连续原文与边注展开组织资料阅读'], palette: ['浅色阅读背景', '深色正文', '主题强调色'], typography: '使用系统字体，标题、正文与来源层级清楚。', composition: '问题输入与资料图形并列，答案和出处按阅读顺序展开', surfaces: '清楚的实色阅读面配细线资料关系', imagery: '资料形态与关系图共享清晰轮廓', motion: '资料关联缓慢变化，正文和输入保持稳定', differentiation: `由资料图谱、浅色阅读材质与关联运动共同定义方向。${stylePrivateMarker}` };
const steps = []; const modelCalls = []; const demoUiRequests = []; let child; let browser; let fake; let pendingDemoUi;
let ready = []; let cancelUpstreamStarted = false; let cancelledUpstream = false; let writerFinalSent = false; let finalSent = false; let failure;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const record = (name, details = {}) => { steps.push({ name, ...details }); console.log('PASS ' + name); };
const frame = (delta, finish = null) => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
function complete(response, content, tool, task) {
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  response.write(frame({ role: 'assistant', reasoning_content: reasoning, ...(tool ? { tool_calls: [{ index: 0, id: 'call_' + modelCalls.length, type: 'function', function: { name: tool.name, arguments: JSON.stringify(tool.args) } }] } : {}) }));
  if (tool) { response.end(frame({}, 'tool_calls') + 'data: [DONE]\n\n'); return; }
  response.write(frame({ content: content.slice(0, 100) }));
  setTimeout(() => {
    if (task === 'generate_prompt') writerFinalSent = true;
    if (task === 'review_design_prompt') finalSent = true;
    response.end(frame({ content: content.slice(100) }) + frame({}, 'stop') + 'data: [DONE]\n\n');
  }, 200);
}
async function fakeModel(request, response) {
  try {
    if (request.url === '/ui-demo-stream') {
      let text = ''; for await (const chunk of request) text += chunk;
      const body = JSON.parse(text); demoUiRequests.push(body);
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Access-Control-Allow-Origin': base });
      response.write(`data: ${JSON.stringify({ type: 'message', content: '正在整理一句话需求并设计页面…' })}\n\n`);
      await new Promise(resolve => { pendingDemoUi = { body, finish(event) { pendingDemoUi = undefined; response.end(`data: ${JSON.stringify(event)}\n\n`); resolve(); } }; });
      return;
    }
    assert.equal(request.url, '/v1/chat/completions');
    let text = ''; for await (const chunk of request) text += chunk;
    const sent = JSON.parse(text); const context = JSON.parse(sent.messages[1].content);
    const brief = context.task === 'review_design_prompt' ? context.request.brief : context.brief;
    if (brief.includes('__CANCEL_FIXTURE__')) {
      response.once('close', () => { if (!response.writableEnded) cancelledUpstream = true; });
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.write(frame({ role: 'assistant', reasoning_content: reasoning, content: '{"developerPrompt":"正在验证取消请求' }));
      cancelUpstreamStarted = true;
      return;
    }
    for (const message of sent.messages.filter(item => item.role === 'assistant')) assert.equal(message.reasoning_content, reasoning);
    const results = sent.messages.filter(item => item.role === 'tool').map(item => JSON.parse(item.content));
    modelCalls.push({ round: modelCalls.length + 1, task: context.task, toolResults: results.length, ...(context.task === 'generate_prompt' ? { catalogCount: context.referenceLibrary.catalogCount, preloadedCount: context.availableCatalog.length } : {}) });
    if (context.task === 'plan_design') {
      assert.equal(sent.tools, undefined);
      assert.ok(sent.messages[0].content.includes(skillText[0]) && sent.messages[0].content.includes(skillText[1]));
      assert.ok(!sent.messages[0].content.includes(skillText[2]));
      return complete(response, JSON.stringify({
        subject: '资料学习工作台', userTask: '学生输入问题、检索课程资料并查看答案来源。',
        taskArchitecture,
        concept: '资料主题图形连接输入与答案区域，保持操作入口清楚。',
        composition: '问题输入与资料主题主视觉并列，下方展示答案和可展开的出处。',
        motionDesign: { primary: 'diagram-paths', secondary: [], trigger: 'action', orchestration: 'reactive', layout: 'flow', rationale: '按任务关系描绘与联动，正文保持稳定' }, primaryVisual: { subject: '课程资料与来源关系图形', visibleScale: '首屏中可辨识的主要图形', material: '边缘清楚、层次分明的资料形态', motion: '资料关系缓慢变化，输入与正文保持稳定，支持暂停。' },
        navigation: '提问、资料与历史记录均有明确可操作入口。', readingArea: '答案和资料出处放在独立稳定阅读面。',
        style,
        assets: [{ name: '资料主题图形', acquisition: '按需求独立绘制或获取合适素材', quality: '主体轮廓清楚，适配首屏尺寸', fallback: '使用静态资料关系图形' }],
        searches: [{ query: '资料图形空间分层', purpose: '查找适合独立装饰层的参考机制', layer: 'page-background' }],
        acceptance: ['问题输入和资料入口可实际操作。', '答案与出处可阅读且不随装饰层位移。', '手机可操作，暂停与减少动态模式有效。'],
      }));
    }
    if (context.task === 'review_design_prompt') {
      assert.equal(sent.tools, undefined);
      assert.ok(skillText.every(text => sent.messages[0].content.includes(text)));
      assert.ok(context.plan.primaryVisual.subject && context.draft.developerPrompt);
      assert.deepEqual(context.plan.taskArchitecture, taskArchitecture);
      assert.deepEqual(context.plan.style, style);
      assert.equal(context.referenceDetails.length, 1);
      return complete(response, JSON.stringify({ verdict: 'pass', summary: '文字审查通过；未渲染页面。', issues: [] }), undefined, context.task);
    }
    assert.equal(context.task, 'generate_prompt');
    assert.ok(!sent.messages[0].content.includes(skillText[0]));
    assert.ok(context.designPlan.primaryVisual.subject);
    assert.deepEqual(context.designPlan.taskArchitecture, taskArchitecture);
    assert.deepEqual(context.designPlan.style, style);
    if (!results.length) return complete(response, null, { name: 'search_reference_library', args: { query: ready.find(entry => entry.stage === 'effect').name, limit: 1 } });
    const last = results.at(-1);
    if (last.candidates) return complete(response, null, { name: 'get_reference_details', args: { refKeys: [last.candidates[0].refKey] } });
    const entry = last.availableCatalog[0];
    assert.ok(entry.implementationKnowledge.implementation.steps.length);
    const developerPrompt = `请在目标工程实际实现资料学习工作台，交付源代码与可运行页面。首屏展示清晰的用途标题、问题输入和资料入口，答案包含来源，具备加载、空状态和错误反馈。参考${entry.title}的真实行为，将视觉效果限制在独立装饰层，正文和输入保持稳定；手机可操作，提供暂停与减少动态处理。演示资料明确标注，实施后核对桌面、触屏和错误恢复，报告真实改动与未验证项目。`;
    complete(response, JSON.stringify({ developerPrompt, requirementDraft: { goal: '资料学习工作台', audience: '学生', features: ['问题输入', '查看资料来源'], visualStyle: '清晰布局', motion: context.visualIntent.intensity, constraints: '' }, mainVisuals: [], message: '已生成测试提示词', referenceEntryIds: [entry.refKey], assumptions: ['本次为本地模拟模型验收。'] }), undefined, context.task);
  } catch {
    response.writeHead(500, { 'Content-Type': 'application/json' }); response.end(JSON.stringify({ error: 'Fixture protocol failure' }));
  }
}
async function jsonRequest(url, body, method = 'POST') {
  return fetch(base + url, body === undefined ? {} : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}
async function waitFor(predicate, milliseconds = 15000) {
  const until = Date.now() + milliseconds;
  while (Date.now() < until) { if (await predicate()) return; await delay(100); }
  throw Error('等待验收条件超时');
}
function demoUiResult(title) {
  return { status: 'ready', message: '页面与专业提示词已生成（UI协议测试示例）', pagePlan: { summary: title, features: ['可点击的示例交互'], layout: '标题与操作按钮', visualStyle: '协议测试基础布局', effects: [], assumptions: ['本页面为本地UI假模型测试示例，不代表真实生成质量。'] }, html: `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${title}</title></head><body><main><h1>${title}</h1><button id="operate">切换示例</button></main><script>document.getElementById('operate').onclick=()=>{document.querySelector('h1').textContent='示例交互已完成'}</script></body></html>`, developerPrompt: `实现${title}与一个可操作按钮；本段为UI协议测试示例。` };
}
async function waitForDemoUi(page) {
  await page.getByRole('status', { name: '页面生成流式回复' }).getByText('正在整理一句话需求并设计页面…', { exact: true }).waitFor();
  await waitFor(() => pendingDemoUi);
  assert.ok(await page.getByRole('link', { name: '查看生成进度', exact: true }).isVisible());
  return pendingDemoUi.body;
}
async function checkGenerationUi(page) {
  const startCount = demoUiRequests.length;
  const firstBrief = '做一个可切换结构的生物学习网站'; const secondBrief = '做一个可调参数的物理实验网站';
  await page.getByRole('button', { name: '新对话', exact: true }).click();
  await page.getByLabel('输入需求或调整意见', { exact: true }).fill(firstBrief);
  await page.getByRole('button', { name: '生成网站', exact: true }).click();
  const first = await waitForDemoUi(page);
  assert.equal(first.task, 'generate_demo'); assert.equal(first.brief, firstBrief); assert.ok(first.conversationId);
  assert.deepEqual(first.messages, [{ role: 'user', content: firstBrief }]);
  assert.equal(await page.getByLabel('输入需求或调整意见', { exact: true }).inputValue(), '');
  pendingDemoUi.finish({ type: 'result', result: demoUiResult('生物示例页面') });
  const preview = page.frameLocator('iframe[title="生成的页面 Demo"]');
  await preview.getByRole('heading', { name: '生物示例页面', exact: true }).waitFor();
  const previewLink = page.getByRole('link', { name: '查看网站预览 →', exact: true });
  await previewLink.waitFor(); assert.equal(await previewLink.getAttribute('href'), '#generated-page'); await previewLink.click();
  await preview.getByRole('button', { name: '切换示例', exact: true }).click();
  await preview.getByRole('heading', { name: '示例交互已完成', exact: true }).waitFor();
  await page.getByLabel('修改这个页面', { exact: true }).fill('生物会话尚未提交的局部修改');
  await page.getByRole('button', { name: '新对话', exact: true }).click();
  assert.equal(await page.locator('iframe[title="生成的页面 Demo"]').count(), 0);
  await page.getByLabel('输入需求或调整意见', { exact: true }).fill(secondBrief);
  await page.getByRole('button', { name: '生成网站', exact: true }).click();
  const second = await waitForDemoUi(page);
  assert.equal(second.task, 'generate_demo'); assert.equal(second.brief, secondBrief); assert.ok(second.conversationId); assert.notEqual(second.conversationId, first.conversationId);
  assert.deepEqual(second.messages, [{ role: 'user', content: secondBrief }]); assert.equal(second.previous, undefined);
  pendingDemoUi.finish({ type: 'error', error: 'UI协议测试：本次生成失败，请重试。' });
  const workspace = page.getByRole('region', { name: '页面生成与预览', exact: true });
  await workspace.getByRole('alert').getByText('UI协议测试：本次生成失败，请重试。', { exact: true }).waitFor();
  const retry = page.getByRole('button', { name: '重试页面生成', exact: true }); await retry.waitFor();
  assert.ok(await retry.isEnabled()); assert.equal(await page.locator('iframe[title="生成的页面 Demo"]').count(), 0);
  await retry.click(); const retried = await waitForDemoUi(page); assert.deepEqual(retried, second);
  pendingDemoUi.finish({ type: 'result', result: demoUiResult('物理示例页面') });
  await preview.getByRole('heading', { name: '物理示例页面', exact: true }).waitFor();
  assert.equal(await page.getByLabel('修改这个页面', { exact: true }).inputValue(), '');
  assert.equal(demoUiRequests.length - startCount, 3);
  await page.getByLabel('修改这个页面', { exact: true }).fill('物理会话尚未提交的局部修改');
  await page.getByRole('button', { name: '对话记录', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: new RegExp(firstBrief) }).click();
  await preview.getByRole('heading', { name: '生物示例页面', exact: true }).waitFor();
  assert.equal(await page.getByLabel('修改这个页面', { exact: true }).inputValue(), '');
  await page.getByRole('button', { name: '对话记录', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: new RegExp(secondBrief) }).click();
  await preview.getByRole('heading', { name: '物理示例页面', exact: true }).waitFor();
  assert.equal(await page.getByLabel('修改这个页面', { exact: true }).inputValue(), '');
  return demoUiRequests.length - startCount;
}

try {
  await access(path.join(standalone, 'server.js')); await mkdir(output, { recursive: true });
  for (const [index, file] of skillFiles.entries()) assert.equal(await readFile(path.join(standalone, 'skills/frontend-design', file), 'utf8'), skillText[index]);
  record('独立产物包含完整设计skill，规划与审查将使用项目内资料');
  fake = createServer((request, response) => { void fakeModel(request, response); }).listen(0, '127.0.0.1');
  await once(fake, 'listening');
  const fakePort = fake.address().port;
  child = spawn(process.execPath, [path.join(standalone, 'start.mjs')], {
    cwd: standalone, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, DEPLOY_RUN_PORT: '5185', PORT: '0', HOSTNAME: '127.0.0.1', MODEL_PROVIDER: 'deepseek', MODEL_BASE_URL: `http://127.0.0.1:${fakePort}/v1`, MODEL_NAME: 'fixture', MODEL_API_KEY: 'fixture', NEXT_TELEMETRY_DISABLED: '1' },
  });
  let startup = '';
  child.stdout.on('data', chunk => { startup += chunk; }); child.stderr.on('data', chunk => { startup += chunk; });
  child.on('error', error => { failure = error; });
  await waitFor(async () => { if (failure) throw failure; if (child.exitCode !== null) throw Error('Standalone进程提前结束'); try { return (await fetch(base + '/api/status')).ok; } catch { return false; } }, 30000);
  record('独立standalone进程启动，未使用Vite或Express');

  const htmlResponse = await fetch(base); const html = await htmlResponse.text(); assert.equal(htmlResponse.status, 200);
  const scripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map(match => match[1]).filter(url => url.startsWith('/_next/'));
  assert.ok(scripts.length); for (const url of scripts) { const response = await fetch(base + url); assert.equal(response.status, 200); await response.arrayBuffer(); }
  record('根HTML和Next前端JS可访问', { scripts: scripts.length });
  const status = await (await jsonRequest('/api/status')).json(); assert.equal(status.model.name, 'fixture'); assert.equal(status.readyCount, 350);
  const catalog = await (await jsonRequest('/api/catalog')).json();
  ready = catalog.entries.filter(entry => entry.status === 'ready' && entry.preview.type === 'video' && entry.preview.verified); assert.equal(ready.length, 350);
  const sources = await (await jsonRequest('/api/sources')).json(); assert.equal(sources.sources.length, 5);
  const library = await (await jsonRequest('/api/design-library')).json(); assert.ok(library.pages.length && library.components.length);
  const example = await (await jsonRequest('/api/design-library/page/' + library.pages[0].id)).json(); assert.ok(example.html.includes('Content-Security-Policy'));
  const first = ready[0];
  const exported = await (await jsonRequest('/api/export', { brief: 'Next迁移验收', selections: [{ entryId: first.id, stage: first.stage, placement: '主题区域', adjustments: '' }] })).json(); assert.ok(exported.markdown.includes(first.sourceUrl));
  record('状态、350条目录、五个来源、设计范例和导出接口保持可用');
  const invalidJson = await fetch(base + '/api/recommend', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' }); assert.equal(invalidJson.status, 400); assert.equal((await invalidJson.json()).code, 'INVALID_JSON');
  const invalidInput = await jsonRequest('/api/recommend', { stage: 'invalid' }); assert.equal(invalidInput.status, 400);
  const unknown = await jsonRequest('/api/not-an-endpoint'); assert.equal(unknown.status, 404); assert.equal((await unknown.json()).code, 'NOT_FOUND');
  record('错误JSON、参数和未知API保留预期状态与错误格式');

  let index = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (index < ready.length) {
      const entry = ready[index++]; assert.ok(entry.preview.url.startsWith('/media/'));
      const response = await fetch(base + entry.preview.url, { headers: { Range: 'bytes=0-31' } });
      assert.equal(response.status, 206, entry.id); assert.match(response.headers.get('content-type'), /^video\//); assert.match(response.headers.get('content-range'), /^bytes 0-31\/\d+$/); assert.equal((await response.arrayBuffer()).byteLength, 32);
    }
  }));
  const fileSize = (await stat(path.join(standalone, first.preview.url))).size; assert.ok(fileSize > 32);
  const head = await fetch(base + first.preview.url, { method: 'HEAD' }); assert.equal(head.status, 200);
  assert.match(head.headers.get('content-type'), /^video\//); assert.equal(head.headers.get('accept-ranges'), 'bytes');
  // Next may strip Content-Length when forwarding a Route Handler Response.
  const contentLength = head.headers.get('content-length'); if (contentLength !== null) assert.equal(Number(contentLength), fileSize);
  assert.equal((await head.arrayBuffer()).byteLength, 0);
  const headRange = await fetch(base + first.preview.url, { method: 'HEAD', headers: { Range: 'bytes=0-31' } });
  assert.equal(headRange.status, 206); assert.equal(headRange.headers.get('content-range'), `bytes 0-31/${fileSize}`); assert.equal((await headRange.arrayBuffer()).byteLength, 0);
  const invalidRange = await fetch(base + first.preview.url, { headers: { Range: 'bytes=999999999999-' } }); assert.equal(invalidRange.status, 416); await invalidRange.arrayBuffer();
  record('全部350条视频Range读取206，HEAD与416正确', { videos: ready.length, concurrency: 6 });

  const response = await jsonRequest('/api/design-prompt/stream', { brief: '制作资料学习工作台，输入问题并查看资料，动效适量', selections: [], conversationId: 'next-standalone-fixture' });
  assert.equal(response.status, 200); assert.match(response.headers.get('content-type'), /text\/event-stream/);
  const reader = response.body.getReader(); const firstChunk = await reader.read(); assert.equal(firstChunk.done, false); assert.equal(finalSent, false, '须在假模型审查完成前收到流式帧');
  const decoder = new TextDecoder(); let streamed = decoder.decode(firstChunk.value, { stream: true }); let draftBeforeWriterCompleted = false;
  for (;;) {
    if (!writerFinalSent && streamed.includes('开发提示词草稿（待审查）')) draftBeforeWriterCompleted = true;
    const chunk = await reader.read(); if (chunk.done) break; streamed += decoder.decode(chunk.value, { stream: true });
  }
  const events = streamed.trim().split(/\r?\n\r?\n/).map(value => JSON.parse(value.replace(/^data:\s*/, '')));
  assert.ok(events.some(event => event.type === 'message'));
  assert.equal(events.at(-1).type, 'result'); assert.equal(events.at(-1).result.referenceEntryIds.length, 1); assert.ok(!streamed.includes(reasoning));
  assert.deepEqual(events.at(-1).result.designProcess, { planned: true, reviewed: true, repaired: false, renderedPageVerified: false });
  for (const key of ['plan', 'designPlan', 'taskArchitecture', 'review', 'designReview', 'rawJSON', 'rawResponse', 'reasoning_content']) assert.equal(Object.hasOwn(events.at(-1).result, key), false);
  assert.ok(!streamed.includes('taskArchitecture') && !streamed.includes(architecturePrivateMarker) && !streamed.includes(stylePrivateMarker) && !streamed.includes('"style"'));
  assert.ok(draftBeforeWriterCompleted, '须在假模型作者完成前收到待审查草稿正文帧'); assert.equal(finalSent, true);
  assert.deepEqual(modelCalls.map(call => call.task), ['plan_design', 'generate_prompt', 'generate_prompt', 'generate_prompt', 'review_design_prompt']);
  const authorCalls = modelCalls.filter(call => call.task === 'generate_prompt');
  assert.equal(modelCalls.length, 5); assert.equal(authorCalls.length, 3); assert.equal(authorCalls[0].preloadedCount, 0); assert.deepEqual(authorCalls.map(call => call.toolResults), [0, 1, 2]);
  record('真实Next SSE经本地假模型规划→搜索→读详情→合成→文字审查，思考字段未进入UI', { providerRequests: modelCalls.length, authorRequests: authorCalls.length, model: '本地模拟DeepSeek协议，无付费外调' });
  const cancelResponse = await jsonRequest('/api/design-prompt/stream', { brief: '__CANCEL_FIXTURE__ 验证停止流式生成', selections: [], conversationId: 'next-standalone-cancel' });
  const cancelReader = cancelResponse.body.getReader(); const early = await cancelReader.read(); assert.equal(early.done, false);
  await waitFor(() => cancelUpstreamStarted, 10000);
  await cancelReader.cancel(); await waitFor(() => cancelledUpstream, 10000);
  record('客户端取消后，Next关闭假模型上游连接');

  browser = await chromium.launch({ headless: true });
  for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
    const context = await browser.newContext({ viewport }); const page = await context.newPage(); const errors = [];
    try {
      page.on('pageerror', error => errors.push(error.message));
      await page.route('**/*', route => route.request().url().startsWith(base + '/') ? route.continue() : route.abort());
      await page.route('**/api/demo/stream', route => route.continue({ url: `http://127.0.0.1:${fakePort}/ui-demo-stream` }));
      await page.goto(base, { waitUntil: 'networkidle' }); await page.getByRole('button', { name: '工作台', exact: true }).waitFor();
      assert.ok(await page.locator('.candidate-card').count());
      if (viewport.width <= 400) {
        const mobileControls = await page.locator('.composer-actions .button, .demo-workspace .button').evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().height));
        assert.ok(mobileControls.length > 0 && mobileControls.every(height => height >= 44), '手机生成与修改入口应有至少44px点击高度');
      }
      if (viewport.width > 400) for (const provenance of ['source-recording', 'reference-recording', 'original']) {
        const entry = ready.find(item => item.preview.provenance === provenance); assert.ok(entry);
        const video = await page.evaluate(async url => {
          const video = document.createElement('video'); video.muted = true; video.src = url; video.preload = 'auto';
          try { return await new Promise((resolve, reject) => { const timer = setTimeout(() => reject(Error('视频解码超时')), 15000); video.onloadeddata = () => { clearTimeout(timer); resolve({ width: video.videoWidth, duration: video.duration }); }; video.onerror = () => { clearTimeout(timer); reject(Error('视频解码失败')); }; video.load(); }); }
          finally { video.removeAttribute('src'); video.load(); }
        }, entry.preview.url);
        assert.ok(video.width > 0 && video.duration > 0);
      }
      await page.locator('.video-expand').first().click(); await page.getByRole('dialog').waitFor(); assert.equal(await page.getByRole('dialog').locator('video').count(), 1);
      await page.screenshot({ path: path.join(output, `standalone-${viewport.width}.png`), fullPage: false });
      await page.getByRole('button', { name: '关闭', exact: true }).click();
      const demoUiRequestCount = await checkGenerationUi(page);
      assert.deepEqual(errors, []);
      record(`${viewport.width}px页面无运行错误、视频放大弹窗可用`, { isolatedBrowserStorage: true, ...(viewport.width > 400 ? { decodedProvenances: 3 } : {}) });
      record(`${viewport.width}px一句话生成网站、可见进度、交互预览、失败重试与会话草稿隔离通过`, { boundary: '仅拦截Demo SSE的本地假模型UI协议测试，不代表真实视觉验收', generateRequests: demoUiRequestCount });
    } finally { await context.close(); }
  }
} catch (error) {
  failure = error; console.error('FAIL ' + (error instanceof Error ? error.message : String(error))); process.exitCode = 1;
} finally {
  await browser?.close();
  if (child && child.exitCode === null) { const exited = once(child, 'exit'); child.kill(); await Promise.race([exited, delay(5000)]); if (child.exitCode === null) child.kill('SIGKILL'); }
  if (fake) { fake.closeAllConnections(); await new Promise(resolve => fake.close(resolve)); }
  await mkdir(output, { recursive: true });
  await writeFile(path.join(output, 'standalone-check.json'), JSON.stringify({ verifiedAt: new Date().toISOString(), success: !failure, boundary: '独立Next生产包+本地假模型协议/UI验收，未验证真实生成视觉质量、付费模型或外部部署平台；浏览器存储隔离，fixture选材历史只写standalone目录。', steps, modelCalls, demoUiRequests: demoUiRequests.map(({ task, conversationId }) => ({ task, conversationId })), ...(failure ? { error: failure instanceof Error ? failure.message : String(failure) } : {}) }, null, 2));
}
