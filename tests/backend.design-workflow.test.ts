import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { generateDesignPrompt } from '../server/design-prompt';
import { SelectionHistoryStore } from '../server/selection-history';
import { pageKeyFor } from '../server/selection-diversity';
import type { CatalogEntry, DesignPromptRequest, DesignPromptResult, MainVisual } from '../shared/types';
import type { ModelConfig } from '../server/model';

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks(); vi.unstubAllGlobals();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const model: ModelConfig = { provider: 'deepseek', baseUrl: 'https://model.example/v1', name: 'deepseek-test', apiKey: 'server-only-key' };
const entry = (id: string, name: string): CatalogEntry => ({ id, name, title: name, stage: 'style', description: name + '独立装饰层的持续运动', aliases: [], tags: [], placements: ['主视觉'], trigger: '持续', sourceId: 'reactbits', sourceUrl: `https://reactbits.dev/components/${id}`, preview: { type: 'video', url: `/media/${id}.webm`, verified: true, provenance: 'source-recording' }, status: 'ready', updatedAt: '' });
const entries = [entry('orbit', 'Prism Orbit'), entry('glass', 'Clear Glass'), entry('grid', 'Grid Scan')];
const request: DesignPromptRequest = { brief: '制作天文观测助手，整理观测步骤和记录，界面清晰', messages: [{ role: 'user', content: '先展示观测任务，保留记录入口' }], selections: [], conversationId: 'workflow-page' };
const requirementDraft = () => ({ goal: '天文观测助手', audience: '观测者', features: ['整理观测步骤', '观测记录'], visualStyle: '清晰', motion: 'expressive' as const, constraints: '先展示观测任务，保留记录入口' });
const prompt = '请在目标工程实际实现天文观测助手，先检查现有工程再决定技术组织。页面中心保留完整可读的任务区，任务步骤与记录入口始终可用。主视觉仅占首屏宽度的10%，采用独立装饰层；正文和输入保持稳定。演示数据标注演示；手机恢复单列，支持暂停与减少动态，并交付源代码、可运行页面和真实检查结果。';
const ready = (changes: Partial<DesignPromptResult> = {}): DesignPromptResult => ({ message: '提示词已整理', developerPrompt: prompt, referenceEntryIds: [], assumptions: [], requirementDraft: requirementDraft(), mainVisuals: [], ...changes });
const observationArchitecture = {
  learningActions: ['查看观测步骤', '记录观测结果'],
  structureCandidates: ['步骤与记录共享工作区', '独立观测记录视图'], chosenStructure: '步骤与记录共享工作区',
  choiceReason: '记录需要保留当前观测步骤的上下文，结构私有标记。',
  taskViews: [{ name: '观测任务', task: '依照步骤观察并记录', workspace: '步骤阅读与当前记录并列', interaction: '选择步骤并填写对应记录', motion: '观测主题示意按步骤变化，阅读与输入稳定', support: '帮助在当前步骤中展开' }],
};
const observationStyle = {
  direction: '深色观测图谱与半透明记录面的空间工作界面', alternatives: ['浅底观测手册配平面星图与步骤标注'],
  palette: ['#101820', '#d7e5e8'], typography: '主题标题搭配清晰的无衬线正文',
  composition: '观测主体与稳定记录区并列，步骤导航形成清楚节奏', surfaces: '细线图谱叠加半透明记录面，正文保持高对比',
  imagery: '准确星图、轨道与观测轮廓共享细致线性语言', motion: '观测图形缓慢环绕，输入与阅读不移动',
  differentiation: '以图谱构图、深色半透明材质和空间运动形成整体方向，风格规划私有标记。',
};
const plan = (subject = '天文观测', taskArchitecture = observationArchitecture, style = observationStyle) => ({ subject, userTask: `${subject}任务与记录`, taskArchitecture, concept: `${subject}主题的空间秩序，规划私有标记`, composition: '主要任务居中，记录入口常驻，装饰主体与阅读面分层', motionDesign: { primary: 'diagram-paths' as const, secondary: [], trigger: 'action' as const, orchestration: 'reactive' as const, layout: 'flow' as const, rationale: '按任务关系描绘与联动，正文保持稳定' }, primaryVisual: { subject: `${subject}主题主体`, visibleScale: '投影主体占首屏宽度约45%', material: '细致半透明材质', motion: '装饰层缓慢环绕，正文静止' }, navigation: '任务和记录用明确入口切换', readingArea: '正文使用稳定的高对比阅读面', style, assets: [{ name: `${subject}主体轮廓`, acquisition: '使用真实可授权轮廓或精细绘制', quality: '轮廓完整，放大无明显锯齿', fallback: '可信静态轮廓' }], searches: [{ query: 'Prism Orbit', purpose: '寻找独立的环绕装饰机制', layer: 'page-background' }], acceptance: ['首屏任务和记录入口清楚', '装饰层不遮挡正文', '手机和减少动态可用'] });
const pass = () => ({ verdict: 'pass', summary: '检查通过，审查私有标记', issues: [] });
const revise = () => ({ verdict: 'revise', summary: '主视觉可见占比不足', issues: [{ category: 'composition', problem: '主体太小，不能形成规划要求的焦点', evidence: '主视觉仅占首屏宽度的10%', fix: '将投影后主体提高到首屏宽度约45%，阅读面保持稳定' }] });

type Call = { body: any; context: any; instruction: string };
type Handler = (call: Call, index: number) => Response | Promise<Response>;
function response(value: unknown, reasoning = '模型私有思考') {
  return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(value), reasoning_content: reasoning } }] }), { headers: { 'Content-Type': 'application/json' } });
}
function tool(name: string, args: unknown) {
  return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null, reasoning_content: '工具私有思考', tool_calls: [{ id: `call-${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] }), { headers: { 'Content-Type': 'application/json' } });
}
function streamed(value: unknown, reasoning: string) {
  const data = (part: unknown) => `data: ${JSON.stringify(part)}\n\n`;
  const content = JSON.stringify(value);
  return new Response(data({ choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: reasoning } }] }) + data({ choices: [{ index: 0, delta: { content: content.slice(0, 32) } }] }) + data({ choices: [{ index: 0, delta: { content: content.slice(32) }, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
}
function rawResponse(content: string) {
  return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }] }), { headers: { 'Content-Type': 'application/json' } });
}
function useModel(handlers: { plan?: Handler; write?: Handler; review?: Handler; format?: Handler } = {}) {
  const calls: Call[] = []; const counts: Record<string, number> = {};
  const mock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    const call = { body, context: JSON.parse(body.messages[1].content), instruction: body.messages[0].content };
    calls.push(call);
    const task = call.context.task; const index = counts[task] || 0; counts[task] = index + 1;
    if (task === 'plan_design') return handlers.plan ? handlers.plan(call, index) : response(plan());
    if (task === 'review_design_prompt') return handlers.review ? handlers.review(call, index) : response(pass());
    if (task === 'generate_prompt') return handlers.write ? handlers.write(call, index) : response(ready());
    if (task === 'repair_design_prompt_json' || task === 'finish_design_prompt') return handlers.format ? handlers.format(call, index) : response(ready());
    throw new Error(`Unexpected workflow task: ${task}`);
  });
  vi.stubGlobal('fetch', mock);
  return { calls, mock, stages: () => calls.filter(call => call.body.messages.length === 2).map(call => call.context.task) };
}
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'design-workflow-')); roots.push(root);
  await mkdir(path.join(root, 'data/case-knowledge'), { recursive: true });
  await writeFile(path.join(root, 'data/catalog.seed.json'), JSON.stringify(entries));
  await writeFile(path.join(root, 'data/case-knowledge/reactbits.json'), JSON.stringify(entries.map(item => ({ entryId: item.id, sourceUrl: item.sourceUrl, basis: 'source-code', implementation: { summary: `${item.name}独立实现知识`, steps: ['创建独立装饰层', '根据时间更新局部绘制', '暂停并清理实例'], dependencies: [], parameters: { duration: '8s' } }, suitableFor: ['主视觉', '背景'], avoidFor: ['正文阅读面'], layers: ['page-background', 'surface'], limitations: ['不遮挡文字', '不阻塞输入'], mobile: '减少绘制数量', reducedMotion: '静态构图', performance: '离屏暂停并清理', evidence: [{ url: item.sourceUrl, kind: 'registry', checkedAt: '2026-10-25T00:00:00.000Z' }], notes: '临时集成测试知识' }))));
  return { root, history: new SelectionHistoryStore(root) };
}
function writeWithReference(call: Call, value: DesignPromptResult, query = 'Prism Orbit', readDetails = true) {
  const results = call.body.messages.filter((message: any) => message.role === 'tool');
  if (!results.length) return tool('search_reference_library', { query });
  const last = JSON.parse(results.at(-1).content);
  if (last.candidates && readDetails) return tool('get_reference_details', { refKeys: last.candidates.map((item: any) => item.refKey) });
  return response(value);
}
function textLeaves(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (!value || typeof value !== 'object') return [];
  return Object.values(value).flatMap(textLeaves);
}

describe('DeepSeek independent design planning and review workflow', () => {
  it('injects the packaged design method into existing stages and selects task-specific interaction guidance', async () => {
    const { root } = await fixture();
    const primary = await readFile('skills/frontend-design/SKILL.md', 'utf8');
    const interaction = await readFile('skills/frontend-design/references/interaction.md', 'utf8');
    const critique = await readFile('skills/frontend-design/references/review.md', 'utf8');
    const network = useModel({});
    const result = await generateDesignPrompt(model, { ...request, brief: '天文观测助手，输入观测记录并在手机切换任务' }, entries, root);
    expect(network.stages()).toEqual(['plan_design', 'generate_prompt', 'review_design_prompt']);
    const [planner, writer, reviewer] = network.calls;
    for (const call of [planner, reviewer]) {
      expect(call.instruction).toContain(primary);
      expect(call.instruction).toContain(interaction);
    }
    expect(reviewer.instruction).toContain(critique);
    expect(writer.context.designPlan).toEqual(plan());
    expect(writer.instruction).not.toContain(primary);
    expect(planner.instruction + writer.instruction).not.toContain(critique);
    expect(result.designProcess?.renderedPageVerified).toBe(false);
    expect(result.developerPrompt).not.toContain(primary);
  });

  it('corrects malformed writer JSON once and still validates the original read-reference ledger', async () => {
    const { root } = await fixture();
    const resultDraft = ready({ referenceEntryIds: ['orbit'] });
    const network = useModel({ write: call => call.body.messages.filter((message: any) => message.role === 'tool').length >= 2 ? rawResponse('{"developerPrompt":"语法缺少闭合') : writeWithReference(call, resultDraft), format: () => response(resultDraft) });
    const result = await generateDesignPrompt(model, request, entries, root);
    expect(network.stages()).toEqual(['plan_design', 'generate_prompt', 'repair_design_prompt_json', 'review_design_prompt']);
    expect(result.referenceEntryIds).toEqual(['orbit']);
    expect(result.designProcess?.reviewed).toBe(true);
  });

  it.each(['malformed-again', 'unread-reference'])('does not loosen source or syntax validation after format correction: %s', async failure => {
    const { root, history } = await fixture();
    const network = useModel({ write: () => rawResponse('{"developerPrompt":"未闭合'), format: () => failure === 'malformed-again' ? rawResponse('{"developerPrompt":"仍未闭合') : response(ready({ referenceEntryIds: ['grid'] })) });
    await expect(generateDesignPrompt(model, request, entries, root)).rejects.toMatchObject({ code: failure === 'malformed-again' ? 'MODEL_INVALID_RESPONSE' : 'MODEL_REFERENCE_NOT_READ' });
    expect(network.calls.filter(call => call.context.task === 'repair_design_prompt_json')).toHaveLength(1);
    expect(await history.list()).toEqual([]);
  });

  it('corrects an unsupported result field without bypassing the strict result schema', async () => {
    const { root } = await fixture();
    const network = useModel({ write: () => response({ ...ready(), assumptionsNote: '只能整理到协议允许的假设字段' }), format: () => response(ready()) });
    const result = await generateDesignPrompt(model, request, entries, root);
    expect(network.stages()).toEqual(['plan_design', 'generate_prompt', 'repair_design_prompt_json', 'review_design_prompt']);
    expect(result).not.toHaveProperty('assumptionsNote');
    expect(result.designProcess?.reviewed).toBe(true);
  });

  it('synthesizes from actual read results if the provider returns a DSML tool request as its final text', async () => {
    const { root } = await fixture();
    const network = useModel({ write: (call, index) => index < 2 ? writeWithReference(call, ready()) : rawResponse('<｜｜DSML｜｜ calls>unexecuted-query</｜｜DSML｜｜ calls>'), format: () => response(ready({ referenceEntryIds: ['orbit'] })) });
    const result = await generateDesignPrompt(model, request, entries, root);
    const synthesis = network.calls.find(call => call.context.task === 'finish_design_prompt')!;
    expect(result.referenceEntryIds).toEqual(['orbit']);
    expect(synthesis.body.tools).toBeUndefined();
    expect(synthesis.context.readReferences.map((entry: { id: string }) => entry.id)).toEqual(['orbit']);
    expect(JSON.stringify(synthesis.context)).not.toContain('unexecuted-query');
    expect(network.stages()).toEqual(['plan_design', 'generate_prompt', 'finish_design_prompt', 'review_design_prompt']);
  });

  it('exhausts the retrieval budget without dropping a brief with no selected references', async () => {
    const { root } = await fixture();
    const network = useModel({ write: () => tool('search_reference_library', { query: '布局' }), format: () => response(ready()) });
    const result = await generateDesignPrompt(model, request, entries, root);
    const synthesis = network.calls.filter(call => call.context.task === 'finish_design_prompt');
    expect(synthesis).toHaveLength(1);
    expect(synthesis[0].body.tools).toBeUndefined();
    expect(synthesis[0].context.readReferences).toEqual([]);
    expect(result.designProcess?.reviewed).toBe(true);
  });

  it('plans, searches and reads references, then reviews before recording a successful result', async () => {
    const { root, history } = await fixture(); const historyAtReview: unknown[][] = [];
    const network = useModel({ write: call => writeWithReference(call, ready({ referenceEntryIds: ['orbit'] })), review: async () => { historyAtReview.push(await history.list()); return response(pass()); } });
    const result = await generateDesignPrompt(model, request, entries, root);
    expect(network.stages()).toEqual(['plan_design', 'generate_prompt', 'review_design_prompt']);
    const [planner, writer, reviewer] = network.calls.filter(call => call.body.messages.length === 2);
    expect(planner.body).not.toHaveProperty('tools'); expect(reviewer.body).not.toHaveProperty('tools');
    expect(writer.body.tools.map((item: any) => item.function.name)).toEqual(['search_reference_library', 'get_reference_details']);
    expect(writer.context.designPlan).toEqual(plan());
    expect(writer.context.availableCatalog).toEqual([]);
    expect(writer.context.referenceLibrary).toMatchObject({ catalogCount: entries.length, mode: 'search-and-read' });
    for (const call of [planner, writer]) {
      expect(JSON.stringify(call.context)).not.toContain('Clear Glass独立实现知识');
      expect(JSON.stringify(call.context)).not.toContain(entries[1].sourceUrl);
    }
    const toolMessages = network.calls.flatMap(call => call.body.messages.filter((message: any) => message.role === 'tool').map((message: any) => JSON.parse(message.content)));
    expect(toolMessages.some((item: any) => item.candidates?.some((candidate: any) => candidate.name === 'Prism Orbit'))).toBe(true);
    expect(toolMessages.some((item: any) => item.availableCatalog?.some((candidate: any) => candidate.implementationKnowledge?.implementation.summary === 'Prism Orbit独立实现知识'))).toBe(true);
    expect(textLeaves(reviewer.context)).toContain(result.developerPrompt);
    expect(historyAtReview).toEqual([[]]);
    expect(result).toMatchObject({ designProcess: { planned: true, reviewed: true, repaired: false, renderedPageVerified: false }, selectionDiversity: { historySaved: true } });
    expect((await history.list()).map(item => item.referenceEntryIds)).toEqual([['orbit']]);
  });

  it('compares only known visual directions from other pages and records the successful direction summary', async () => {
    const { root, history } = await fixture(); const selectedPlan = plan();
    const previousDirection = { direction: '纸本档案与朱色批注的阅读界面', palette: ['#f6f1e7', '#6c251e'], typography: '宋体标题配清楚的黑体标注', composition: '原文纵向阅读，批注沿段落展开', surfaces: '哑光纸纹与细线注释', imagery: '档案原件与单色线描', motion: '批注关联按选择展开' };
    await history.record({ pageKey: 'other-page', purpose: '其他页面的已知方向', referenceEntryIds: [], mainVisuals: [], visualDirection: previousDirection });
    await history.record({ pageKey: 'legacy-page', purpose: 'LEGACY_STYLE_UNKNOWN', referenceEntryIds: [], mainVisuals: [] });
    await history.record({ pageKey: pageKeyFor(request), purpose: '当前页面', referenceEntryIds: [], mainVisuals: [], visualDirection: { ...previousDirection, direction: 'CURRENT_PAGE_STYLE_SHOULD_NOT_COMPARE' } });
    const network = useModel({ plan: () => response(selectedPlan) });
    const result = await generateDesignPrompt(model, request, entries, root);
    const planner = network.calls.find(call => call.context.task === 'plan_design')!;
    expect(planner.context.recentVisualDirections).toHaveLength(1);
    const recentText = JSON.stringify(planner.context.recentVisualDirections);
    for (const value of textLeaves(previousDirection)) expect(recentText).toContain(value);
    expect(recentText).not.toMatch(/CURRENT_PAGE_STYLE_SHOULD_NOT_COMPARE|LEGACY_STYLE_UNKNOWN/);
    expect(network.calls.find(call => call.context.task === 'generate_prompt')?.context.designPlan.style).toEqual(selectedPlan.style);
    expect(network.calls.find(call => call.context.task === 'review_design_prompt')?.context.plan.style).toEqual(selectedPlan.style);
    expect(network.calls.find(call => call.context.task === 'review_design_prompt')?.context.recentVisualDirections).toEqual(planner.context.recentVisualDirections);
    const saved = (await history.list()).find(item => item.pageKey === pageKeyFor(request))!;
    const { alternatives: _alternatives, differentiation: _differentiation, ...visualDirection } = selectedPlan.style;
    expect(saved.visualDirection).toEqual(visualDirection);
    expect(saved.visualDirection).not.toHaveProperty('alternatives');
    expect(saved.visualDirection).not.toHaveProperty('differentiation');
    expect(JSON.stringify(saved)).not.toContain(result.developerPrompt);
    expect(JSON.stringify(saved)).not.toContain('风格规划私有标记');
  });

  it('repairs a repeated whole-style combination once using the same previous direction in both reviews', async () => {
    const { root, history } = await fixture();
    const previousDirection = { direction: '暗场中心模型', palette: ['深墨青'], typography: '窄黑体与等宽编号', composition: '中心模型与固定侧栏', surfaces: '暗场与纸卡', imagery: '三维剖切', motion: '自转与装配' };
    await history.record({ pageKey: 'older-project', purpose: '其他项目', referenceEntryIds: [], visualDirection: previousDirection });
    const repeated = '主体居中，固定侧栏，窄黑体标题与等宽编号，三维剖切图配自转和装配；仅把暗底改为白底。';
    const replacement = ready({ developerPrompt: prompt + '整页采用不对称图版与大字标题，分层平面线描配阶段推演，解释就近展开。' });
    const seen: unknown[] = [];
    const network = useModel({
      write: (_call, index) => response(index ? replacement : ready({ developerPrompt: prompt + repeated })),
      review: (call, index) => { seen.push(call.context.recentVisualDirections); return response(index ? pass() : { verdict: 'revise', summary: '整页视觉差异未落实', issues: [{ category: 'implementation', problem: '仅改变明暗，构图、字形和图像组合仍沿用旧方案', evidence: repeated, fix: '落实选定整页方向中的构图和图像语言变化，保留已有功能与确认项' }] }); },
    });
    const result = await generateDesignPrompt(model, request, entries, root);
    expect(network.stages()).toEqual(['plan_design', 'generate_prompt', 'review_design_prompt', 'generate_prompt', 'review_design_prompt']);
    expect(seen).toEqual([expect.arrayContaining([{ purpose: '其他项目', visualDirection: previousDirection }]), expect.arrayContaining([{ purpose: '其他项目', visualDirection: previousDirection }])]);
    expect(result.developerPrompt).toContain('不对称图版');
    expect(result.designProcess?.repaired).toBe(true);
    expect((await history.list()).filter(item => item.pageKey === pageKeyFor(request))).toHaveLength(1);
  });

  it.each([
    { subject: '有机化学实验', style: { direction: '明亮实验剖面与精细分子结构的联动工作台', alternatives: ['暗底发光反应路径与分步实验控制'], palette: ['#edf5f0', '#183b35', '#bd5b35'], typography: '紧凑黑体标题与清楚的实验数据字形', composition: '条件控制与分子阶段并列，实验结果就近展开', surfaces: '哑光浅色操作面配清晰细分隔', imagery: '准确的分子结构与细致半透明剖面', motion: '结构拆解与条件和阶段同步，输入稳定', differentiation: '明亮哑光、剖面图像和联动变化形成完整实验方向' }, architecture: { learningActions: ['调整反应条件', '对照反应阶段'], structureCandidates: ['条件与反应阶段联动工作区', '逐步实验流程'], chosenStructure: '条件与反应阶段联动工作区', choiceReason: '操作条件与反应阶段需要同时对照。', taskViews: [{ name: '反应实验', task: '比较条件对反应过程的影响', workspace: '条件控制与阶段演示并列', interaction: '调整条件并定位反应阶段', motion: '阶段变化与条件操作联动', support: '围绕当前阶段展开解释' }] } },
    { subject: '古诗词阅读', style: { direction: '墨青长卷与留白意象的诗句阅读空间', alternatives: ['朱色刻本与版画意象的段落批注页'], palette: ['#142d2c', '#e7ece5', '#9db2a8'], typography: '宋体诗句与克制的黑体注释形成疏密节奏', composition: '原文连续阅读，意象与注释随诗句展开', surfaces: '低光泽深色底与轻薄注释面形成安静层次', imagery: '局部留白的水墨意象与诗句语义对应', motion: '意象随选句缓慢舒展，原文与注释稳定', differentiation: '长卷留白、宋体阅读、水墨图像与舒展节奏共同形成方向' }, architecture: { learningActions: ['阅读原文', '对照意象注释'], structureCandidates: ['原文与注释的阅读展开结构', '篇目选择与阅读分视图'], chosenStructure: '原文与注释的阅读展开结构', choiceReason: '阅读需要稳定连续的原文空间，注释随选中的诗句出现。', taskViews: [{ name: '诗词阅读', task: '联系诗句与意象理解原文', workspace: '原文居中，注释在所选诗句附近展开', interaction: '选择诗句查看对应意象与注释', motion: '意象随诗句选择变化，原文保持稳定', support: '赏析问题从当前诗句进入' }] } },
  ])('passes the $subject task architecture and complete visual direction unchanged to the writer and reviewer', async ({ subject, architecture, style }) => {
    const { root } = await fixture(); const selectedPlan = plan(subject, architecture, style);
    const network = useModel({ plan: () => response(selectedPlan) });
    const result = await generateDesignPrompt(model, { ...request, brief: `制作${subject}助手，只生成所需提示词` }, entries, root);
    const planner = network.calls.find(call => call.context.task === 'plan_design');
    expect(planner).toBeDefined();
    expect(planner?.context.brief).toContain(subject);
    expect(network.calls.find(call => call.context.task === 'generate_prompt')?.context.designPlan).toEqual(selectedPlan);
    expect(network.calls.find(call => call.context.task === 'generate_prompt')?.context.designPlan.taskArchitecture).toEqual(architecture);
    expect(network.calls.find(call => call.context.task === 'review_design_prompt')?.context.plan.taskArchitecture).toEqual(architecture);
    expect(network.calls.find(call => call.context.task === 'generate_prompt')?.context.designPlan.style).toEqual(style);
    expect(network.calls.find(call => call.context.task === 'review_design_prompt')?.context.plan.style).toEqual(style);
    expect(result).toMatchObject({ designProcess: { planned: true, reviewed: true, renderedPageVerified: false } });
  });

  it('still refuses a searched reference when the writer never reads its full details', async () => {
    const { root, history } = await fixture();
    const network = useModel({ write: call => writeWithReference(call, ready({ referenceEntryIds: ['orbit'] }), 'Prism Orbit', false) });
    await expect(generateDesignPrompt(model, request, entries, root)).rejects.toMatchObject({ code: 'MODEL_REFERENCE_NOT_READ' });
    expect(network.stages()).toEqual(['plan_design', 'generate_prompt']);
    expect(await history.list()).toEqual([]);
  });

  it('repairs once with the review issues, preserves confirmed scope and requirement draft, and reviews the replacement', async () => {
    const { root, history } = await fixture();
    const selectedRequest: DesignPromptRequest = { ...request, selections: [{ entryId: 'glass', stage: 'style', target: '记录卡片', placement: '记录卡片', layer: 'surface', adjustments: '保留透明内部', preserve: ['记录内容', '导航入口'] }] };
    const first = ready({ referenceEntryIds: ['glass'] });
    const replacement = ready({ developerPrompt: prompt.replace('主视觉仅占首屏宽度的10%', '主视觉占首屏宽度约45%'), referenceEntryIds: ['glass'] });
    const historyAtReview: unknown[][] = [];
    const network = useModel({ write: (_call, index) => response(index ? replacement : first), review: async (_call, index) => { historyAtReview.push(await history.list()); return response(index ? pass() : revise()); } });
    const result = await generateDesignPrompt(model, selectedRequest, entries, root);
    expect(network.stages()).toEqual(['plan_design', 'generate_prompt', 'review_design_prompt', 'generate_prompt', 'review_design_prompt']);
    const writers = network.calls.filter(call => call.context.task === 'generate_prompt');
    expect(writers[1].context.designPlan).toEqual(plan());
    expect(writers[1].context.designReview).toMatchObject({ previousResult: { requirementDraft: first.requirementDraft, referenceEntryIds: ['glass'] }, issues: revise().issues });
    expect(writers[1].context.confirmedSelections[0]).toMatchObject(selectedRequest.selections[0]);
    const reviews = network.calls.filter(call => call.context.task === 'review_design_prompt');
    expect(JSON.stringify(reviews[0].context)).toContain('主视觉仅占首屏宽度的10%');
    expect(JSON.stringify(reviews[1].context)).toContain('主视觉占首屏宽度约45%');
    expect(historyAtReview).toEqual([[], []]);
    expect(result.requirementDraft).toEqual(first.requirementDraft);
    expect(result.developerPrompt).toContain('主视觉占首屏宽度约45%'); expect(result.developerPrompt).toContain('保留：记录内容、导航入口');
    expect(result).toMatchObject({ designProcess: { planned: true, reviewed: true, repaired: true, renderedPageVerified: false } });
    expect(await history.list()).toHaveLength(1);
  });

  it('returns a safe failure after the second failed review and never records either draft', async () => {
    const { root, history } = await fixture();
    const network = useModel({ review: () => response(revise()) });
    await expect(generateDesignPrompt(model, request, entries, root)).rejects.toMatchObject({ code: 'MODEL_DESIGN_REVIEW_FAILED' });
    expect(network.stages()).toEqual(['plan_design', 'generate_prompt', 'review_design_prompt', 'generate_prompt', 'review_design_prompt']);
    expect(await history.list()).toEqual([]);
  });

  it('reuses this request\'s already-read references during repair without preloading unrelated cases', async () => {
    const { root } = await fixture();
    const first = ready({ referenceEntryIds: ['orbit'] });
    const replacement = ready({ referenceEntryIds: ['orbit'], developerPrompt: prompt.replace('主视觉仅占首屏宽度的10%', '主视觉占首屏宽度约45%') });
    const network = useModel({ write: call => call.context.designReview ? response(replacement) : writeWithReference(call, first), review: (_call, index) => response(index ? pass() : revise()) });
    const result = await generateDesignPrompt(model, request, entries, root);
    const repair = network.calls.filter(call => call.context.task === 'generate_prompt').find(call => call.context.designReview)!;
    expect(repair.context.availableCatalog.map((item: any) => item.id)).toEqual(['orbit']);
    expect(repair.context.availableCatalog[0].implementationKnowledge.implementation.summary).toBe('Prism Orbit独立实现知识');
    expect(result.referenceEntryIds).toEqual(['orbit']);
  });

  it('keeps the server-owned requirement snapshot when a repair rephrases it and focuses the second review on prior issues', async () => {
    const { root } = await fixture();
    const first = ready();
    const changed = ready({ developerPrompt: prompt.replace('主视觉仅占首屏宽度的10%', '主视觉占首屏宽度约45%'), requirementDraft: { ...requirementDraft(), goal: '天文观测与记录助手' } });
    const network = useModel({ write: (_call, index) => response(index ? changed : first), review: (_call, index) => response(index ? pass() : revise()) });
    const result = await generateDesignPrompt(model, request, entries, root);
    expect(result.requirementDraft).toEqual(first.requirementDraft);
    const reviews = network.calls.filter(call => call.context.task === 'review_design_prompt');
    expect(reviews[1].context.previousIssues).toEqual(revise().issues);
    expect(reviews[1].context.draft.requirementDraft).toEqual(first.requirementDraft);
    expect(result.designProcess?.repaired).toBe(true);
  });

  it.each(['requirement-draft', 'confirmed-reference'])('does not accept a repair that drops the existing %s', async dropped => {
    const { root, history } = await fixture();
    const selectedRequest: DesignPromptRequest = { ...request, selections: [{ entryId: 'glass', stage: 'style', placement: '记录卡片', target: '记录卡片', layer: 'surface', adjustments: '保持内部', preserve: ['记录内容'] }] };
    const first = ready({ referenceEntryIds: ['glass'] }); const broken = ready({ referenceEntryIds: ['glass'] });
    if (dropped === 'requirement-draft') delete broken.requirementDraft; else broken.referenceEntryIds = [];
    const network = useModel({ write: (_call, index) => response(index ? broken : first), review: (_call, index) => response(index ? pass() : revise()) });
    const outcome = await generateDesignPrompt(model, selectedRequest, entries, root).then(result => ({ result }), error => ({ error }));
    expect(network.calls.filter(call => call.context.task === 'generate_prompt')).toHaveLength(2);
    if ('result' in outcome) {
      expect(outcome.result.requirementDraft).toEqual(first.requirementDraft);
      expect(outcome.result.referenceEntryIds).toContain('glass');
      expect(outcome.result.developerPrompt).toContain('保留：记录内容');
    } else expect(await history.list()).toEqual([]);
  });

  it('plans once and reviews only the final selection after the existing diversity reselection', async () => {
    const { root, history } = await fixture();
    const initialVisual: MainVisual[] = [{ role: 'hero', family: 'image-orbit', entryIds: ['orbit'], description: '图像围绕观测主体运动' }];
    for (const pageKey of ['old-one', 'old-two']) await history.record({ pageKey, purpose: '其他页面', referenceEntryIds: ['orbit'], mainVisuals: initialVisual });
    const replacementVisual: MainVisual[] = [{ role: 'hero', family: 'grid-scan', entryIds: ['grid'], description: '网格扫描构成观测主题' }];
    const network = useModel({ write: call => {
      const reselection = !!call.context.reselection;
      return writeWithReference(call, ready({ developerPrompt: prompt + (reselection ? '本轮改为网格扫描主视觉。' : ''), referenceEntryIds: [reselection ? 'grid' : 'orbit'], mainVisuals: reselection ? replacementVisual : initialVisual }), reselection ? 'Grid Scan' : 'Prism Orbit');
    } });
    const result = await generateDesignPrompt(model, request, entries, root);
    expect(network.stages()).toEqual(['plan_design', 'generate_prompt', 'generate_prompt', 'review_design_prompt']);
    expect(result.referenceEntryIds).toEqual(['grid']); expect(result.selectionDiversity).toMatchObject({ reselected: true, keptOriginal: false });
    const reviewer = network.calls.find(call => call.context.task === 'review_design_prompt')!;
    expect(JSON.stringify(reviewer.context)).toContain('本轮改为网格扫描主视觉');
    expect((await history.list())[0].referenceEntryIds).toEqual(['grid']);
  });

  it.each(['plan_design', 'review_design_prompt'])('never writes success history when cancelled during %s', async stage => {
    const { root, history } = await fixture(); const controller = new AbortController();
    const abort: Handler = () => { controller.abort(new DOMException('Stopped by user', 'AbortError')); throw controller.signal.reason; };
    const network = useModel(stage === 'plan_design' ? { plan: abort } : { review: abort });
    await expect(generateDesignPrompt(model, request, entries, root, { signal: controller.signal })).rejects.toThrow();
    expect(controller.signal.aborted).toBe(true);
    expect(network.calls.some(call => call.context.task === stage)).toBe(true);
    expect(await history.list()).toEqual([]);
  });

  it.each(['plan_design', 'review_design_prompt'])('propagates invalid %s output instead of returning a successful draft', async stage => {
    const { root, history } = await fixture();
    const malformed: Handler = () => response({ message: '不能冒充有效阶段结果' });
    const network = useModel(stage === 'plan_design' ? { plan: malformed } : { review: malformed });
    await expect(generateDesignPrompt(model, request, entries, root)).rejects.toThrow();
    expect(network.calls.some(call => call.context.task === stage)).toBe(true);
    if (stage === 'plan_design') expect(network.calls.some(call => call.context.task === 'generate_prompt')).toBe(false);
    expect(await history.list()).toEqual([]);
  });

  it('shows stage progress and labels the writer draft while hiding planner/reviewer JSON and private reasoning', async () => {
    const { root } = await fixture(); const messages: string[] = [];
    useModel({ plan: () => streamed(plan(), 'planner-reasoning-private'), write: () => streamed(ready(), 'writer-reasoning-private'), review: () => streamed(pass(), 'reviewer-reasoning-private') });
    const result = await generateDesignPrompt(model, request, entries, root, { onMessage: content => messages.push(content) });
    expect(result.designProcess).toEqual({ planned: true, reviewed: true, repaired: false, renderedPageVerified: false });
    expect(JSON.stringify(result)).not.toMatch(/规划私有标记|结构私有标记|风格规划私有标记|审查私有标记|taskArchitecture|primaryVisual|verdict/);
    expect(messages.some(content => /规划|构思/.test(content))).toBe(true);
    expect(messages.some(content => /审查|审核/.test(content))).toBe(true);
    expect(messages.some(content => /待审查|待审核/.test(content))).toBe(true);
    expect(messages.some(content => content.includes('页面中心保留完整可读的任务区'))).toBe(true);
    const visible = messages.join('\n');
    for (const hidden of ['规划私有标记', '结构私有标记', '风格规划私有标记', '审查私有标记', 'planner-reasoning-private', 'writer-reasoning-private', 'reviewer-reasoning-private', '"taskArchitecture"', '"style"', '"primaryVisual"', '"verdict"']) expect(visible).not.toContain(hidden);
  });

  it('keeps the compatible provider on its existing single writer request', async () => {
    const { root } = await fixture(); const compatible: ModelConfig = { provider: 'compatible', baseUrl: 'https://model.example/v1', name: 'compatible-test', apiKey: 'server-only-key' };
    const network = useModel();
    const result = await generateDesignPrompt(compatible, request, entries, root);
    expect(network.stages()).toEqual(['generate_prompt']); expect(network.mock).toHaveBeenCalledTimes(1);
    expect(result.developerPrompt).toContain('页面中心保留完整可读的任务区'); expect(result).not.toHaveProperty('designProcess');
  });

  it('keeps Coze on its existing single writer request', async () => {
    const { root } = await fixture(); const contexts: any[] = [];
    const coze: ModelConfig = { provider: 'coze', baseUrl: 'https://coze.example', name: 'Coze', apiKey: 'server-only-key', botId: '123' };
    const mock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const sent = JSON.parse(String(init?.body)).additional_messages[0].content;
      contexts.push(JSON.parse(sent.split('待分析资料：\n')[1]));
      return new Response(`event: conversation.message.completed\ndata: ${JSON.stringify({ id: 'answer', role: 'assistant', type: 'answer', content_type: 'text', content: JSON.stringify(ready()) })}\n\nevent: conversation.chat.completed\ndata: {"status":"completed"}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
    });
    vi.stubGlobal('fetch', mock);
    const result = await generateDesignPrompt(coze, request, entries, root);
    expect(contexts.map(context => context.task)).toEqual(['generate_prompt']); expect(mock).toHaveBeenCalledTimes(1);
    expect(result.developerPrompt).toContain('页面中心保留完整可读的任务区'); expect(result).not.toHaveProperty('designProcess');
  });
});
