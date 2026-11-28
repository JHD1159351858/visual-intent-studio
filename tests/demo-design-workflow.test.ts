import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { generateDemo } from '../server/demo';
import { generateDesignPrompt } from '../server/design-prompt';
import { SelectionHistoryStore } from '../server/selection-history';
import type { DesignPlan } from '../shared/design-planning';
import type { ComponentImplementation, PageRecipe } from '../shared/design-library';
import type { CatalogEntry, DemoRequest, DemoResult, DesignPromptResult } from '../shared/types';
import type { DeepSeekConfig } from '../server/deepseek';
import { ApiError } from '../server/core';

vi.mock('../server/design-prompt', () => ({ generateDesignPrompt: vi.fn() }));
const design = vi.mocked(generateDesignPrompt);
const model: DeepSeekConfig = { provider: 'deepseek', baseUrl: 'https://model.example/v1', name: 'test', apiKey: 'server-only-test-key' };
const request: DemoRequest = { task: 'generate_demo', brief: '做一个有强动效的生物学习网站', messages: [{ role: 'user', content: '说明与输入保持稳定' }], selections: [] };
const approved = (): DesignPromptResult => ({ message: '仅完成设计提示词审查', developerPrompt: '请在目标工程实际实现生物学习网站，采用宽阔的标本观察工作区、稳定的解释阅读面和细致的结构变化；保持用户任务、清晰的输入与学习反馈，提供暂停和减少动态控制，所有教学示意内容均明确标注。', referenceEntryIds: [], mainVisuals: [], assumptions: [] });
const plan = (): DesignPlan => ({
  subject: '生物', userTask: '观察结构变化并解释现象',
  taskArchitecture: { learningActions: ['观察', '解释'], structureCandidates: ['观察与说明并列'], chosenStructure: '观察与说明并列', choiceReason: '观察时可对照说明', taskViews: [{ name: '观察', task: '比较结构', workspace: '图形与说明并列', interaction: '选择结构并查看解释', motion: '图形变化，正文稳定', support: '就近解释' }] },
  concept: '标本观察', composition: '观察与说明并列', primaryVisual: { subject: '生物结构', visibleScale: '观察区内清楚可辨', material: '细致示意线条', motion: '结构渐变' }, navigation: '观察与练习入口', readingArea: '稳定说明面',
  motionDesign: { primary: 'diagram-paths', secondary: [], trigger: 'load', orchestration: 'continuous', layout: 'split', rationale: '结构路径帮助观察关系' },
  style: { direction: '自然标本图谱', alternatives: [], palette: ['暖白', '草绿'], typography: '清晰系统字体', composition: '观察与阅读并列', surfaces: '实色阅读面', imagery: '精细结构示意', motion: '结构渐变与反馈', differentiation: '按观察任务组织' }, assets: [], searches: [], acceptance: ['观察和说明可用'],
});
const ready = (): DemoResult => ({ status: 'ready', message: '页面代码已生成', pagePlan: { summary: '结构观察', features: ['结构选择'], layout: '观察与说明并列', visualStyle: '自然标本图谱', effects: [], assumptions: [] }, html: '<!doctype html><html><head><title>结构观察</title></head><body><main id="specimen"><h1>教学示意</h1><button id="choose">切换结构</button></main><script>document.getElementById("choose").onclick=()=>{document.querySelector("h1").textContent="结构已切换"}</script></body></html>', developerPrompt: '实现结构观察与说明，保留暂停和减少动态要求。' });
const roots: string[] = [];
async function root() { const value = await mkdtemp(path.join(tmpdir(), 'demo-design-workflow-')); roots.push(value); return value; }
const upstream = (value: DemoResult = ready()) => new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(value) } }] }), { headers: { 'Content-Type': 'application/json' } });
async function designBasis(directory: string) {
  const catalog: CatalogEntry[] = ['confirmed', 'approved', 'automatic'].map(id => ({ id, name: id, title: id, stage: 'style', description: '独立观察纹理', aliases: [], tags: [], placements: ['观察区'], trigger: '持续', sourceId: 'reactbits', sourceUrl: `https://reference.example/${id}`, preview: { type: 'video', url: `/media/${id}.webm`, verified: true, provenance: 'source-recording' }, status: 'ready', updatedAt: '' }));
  const components: ComponentImplementation[] = catalog.map(entry => ({ id: `native-${entry.id}`, title: entry.title, entryId: entry.id, sourceUrl: entry.sourceUrl, description: entry.description, layer: 'surface', parameters: {}, compatibleWith: [], conflicts: [], mobileBehavior: '保持可用', reducedMotion: '静态图形', limitations: ['原生适配'], code: { html: `<div class="${entry.id}">示意</div>`, css: `.${entry.id}{opacity:.9}`, js: '' }, htmlPath: `design-library/components/${entry.id}.html`, posterPath: `design-library/previews/${entry.id}.png` }));
  const recipe: PageRecipe = { id: 'biology-lab', title: '标本观察范例', description: '生物观察', aliases: ['生物学习'], purpose: '观察结构', features: ['选择标本'], sections: [{ id: 'specimen', title: '观察区', purpose: '观察结构' }], tokens: { colors: { background: '#fff' }, fonts: { body: 'system-ui' }, spacing: [8, 16], radius: 12 }, interactions: [], componentIds: components.map(item => item.id), referenceEntryIds: catalog.map(item => item.id), pairingRules: [], htmlPath: 'design-library/pages/biology-lab.html', posterPath: 'design-library/previews/biology-lab.png' };
  await mkdir(path.join(directory, 'data'), { recursive: true });
  await mkdir(path.dirname(path.join(directory, recipe.htmlPath)), { recursive: true });
  await writeFile(path.join(directory, 'data/design-pages.json'), JSON.stringify([recipe]));
  await writeFile(path.join(directory, 'data/design-components.json'), JSON.stringify(components));
  await writeFile(path.join(directory, recipe.htmlPath), ready().html.replace('<main', '<main data-template="AUTOMATIC_WHOLE_PAGE_TEMPLATE"'));
  return { catalog, recipe };
}

beforeEach(() => {
  design.mockReset();
  design.mockImplementation(async (_config, _request, _entries, _root, options) => {
    options?.onMessage?.('正在规划任务与整页视觉方向…');
    options?.onMessage?.('开发提示词草稿（待审查）\n内部草稿');
    options?.onPlan?.(plan());
    options?.onMessage?.(approved().developerPrompt);
    return approved();
  });
});
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllGlobals(); await Promise.all(roots.splice(0).map(value => rm(value, { recursive: true, force: true }))); });

describe('reviewed design to runnable HTML', () => {
  it('implements the reviewed prompt before persisting one successful page summary', async () => {
    const directory = await root(); const progress: string[] = []; let context: any; let instruction = '';
    vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => {
      expect(design).toHaveBeenCalledOnce();
      expect(await new SelectionHistoryStore(directory).list()).toEqual([]);
      const body = JSON.parse(String(init.body)); context = JSON.parse(body.messages[1].content); instruction = body.messages[0].content;
      return upstream();
    }));
    const result = await generateDemo(model, request, [], directory, { onMessage: value => progress.push(value) });
    expect(design).toHaveBeenCalledWith(model, { brief: request.brief, messages: request.messages, selections: [] }, [], directory, expect.objectContaining({ persistHistory: false, onPlan: expect.any(Function), signal: expect.any(AbortSignal) }));
    expect(context.approvedDesignPrompt).toBe(approved().developerPrompt);
    expect(context.pageDirection).toMatchObject({ structure: plan().taskArchitecture.chosenStructure, navigation: plan().navigation, entryComposition: plan().composition, views: plan().taskArchitecture.taskViews, style: { imagery: plan().style.imagery, surfaces: plan().style.surfaces }, primaryVisual: plan().primaryVisual, motion: plan().motionDesign });
    expect(context.motionImplementationGuidance).toContain('暂停后继续操作');
    expect(context.motionImplementationGuidance).toContain('路径');
    expect(context.motionImplementationGuidance.length).toBeLessThan(14500);
    expect(instruction).toContain('approvedDesignPrompt'); expect(instruction).toContain('安全协议'); expect(instruction).toContain('只提供实现参考');
    expect(result.html).toContain('Content-Security-Policy');
    expect(progress).toContain('正在规划任务与整页视觉方向…');
    expect(progress.join('\n')).not.toContain('内部草稿'); expect(progress).not.toContain(approved().developerPrompt);
    const records = await new SelectionHistoryStore(directory).list();
    expect(records).toHaveLength(1); expect(records[0].visualDirection?.direction).toBe(plan().style.direction);
    expect(records[0].siteStructure).toMatchObject({ entry: plan().composition, navigation: plan().navigation, views: [{ interaction: plan().taskArchitecture.taskViews[0].interaction }] });
    expect(records[0].motionDesign).toEqual({ primary: 'diagram-paths', secondary: [], trigger: 'load', orchestration: 'continuous', layout: 'split' });
    expect(JSON.stringify(records)).not.toContain(approved().developerPrompt);
  });

  it('keeps identical briefs in different conversations as separate successful pages', async () => {
    const directory = await root(); vi.stubGlobal('fetch', vi.fn(async () => upstream()));
    for (const conversationId of ['first-page', 'second-page']) {
      await generateDemo(model, { ...request, conversationId }, [], directory);
      expect(design.mock.calls.at(-1)?.[1].conversationId).toBe(conversationId);
    }
    expect(await new SelectionHistoryStore(directory).list()).toHaveLength(2);
  });

  it('records a ready static page without a dynamic motion-design summary', async () => {
    const directory = await root(); vi.stubGlobal('fetch', vi.fn(async () => upstream()));
    await generateDemo(model, { ...request, brief: '做一个纯静态的课程资料页', messages: [] }, [], directory);
    const records = await new SelectionHistoryStore(directory).list();
    expect(records).toHaveLength(1); expect(records[0].visualDirection?.direction).toBe(plan().style.direction);
    expect(records[0]).not.toHaveProperty('motionDesign');
  });

  it('permits an approved full-library reference outside the earlier keyword shortlist', async () => {
    const directory = await root();
    const catalog: CatalogEntry[] = Array.from({ length: 22 }, (_, index) => ({ id: `reference-${index}`, name: `Reference${index}`, title: `参考${index}`, stage: 'style', description: '独立纹理', aliases: [], tags: [], placements: ['背景'], trigger: '持续', sourceId: 'reactbits', sourceUrl: `https://reference.example/${index}`, preview: { type: 'video', url: `/media/${index}.webm`, verified: true, provenance: 'source-recording' }, status: 'ready', updatedAt: '' }));
    const chosen = catalog.at(-1)!; design.mockResolvedValue({ ...approved(), referenceEntryIds: [chosen.id] });
    let context: any; const page = ready(); page.pagePlan!.effects = [{ target: 'specimen', layer: 'page-background', behavior: '纹理变化', referenceEntryId: chosen.id, adaptation: '原生实现', preserve: ['说明'] }];
    vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => { context = JSON.parse(JSON.parse(String(init.body)).messages[1].content); return upstream(page); }));
    await expect(generateDemo(model, request, catalog, directory)).resolves.toMatchObject({ status: 'ready' });
    expect(context.availableCatalog.map((item: any) => item.id)).toContain(chosen.id);
  });

  it.each([false, true])('includes a whole-page template only when explicitly named: %s', async explicit => {
    const directory = await root(); const { catalog, recipe } = await designBasis(directory);
    design.mockResolvedValue({ ...approved(), referenceEntryIds: ['approved'] });
    const body: DemoRequest = { ...request, brief: request.brief + (explicit ? `，参考《${recipe.title}》` : ''), selections: [{ entryId: 'confirmed', stage: 'style', placement: '观察区', target: 'specimen', layer: 'surface', adjustments: '' }] };
    const page = ready(); page.pagePlan!.effects = [{ target: 'specimen', layer: 'surface', behavior: '静态纹理', referenceEntryId: 'confirmed', adaptation: '原生适配', preserve: ['说明'] }];
    let context: any;
    vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => { context = JSON.parse(JSON.parse(String(init.body)).messages[1].content); return upstream(page); }));
    await generateDemo(model, body, catalog, directory);
    if (explicit) expect(context.designBasis.selectedRecipe.html).toContain('AUTOMATIC_WHOLE_PAGE_TEMPLATE');
    else { expect(context.designBasis.selectedRecipe).toBeNull(); expect(JSON.stringify(context)).not.toContain('AUTOMATIC_WHOLE_PAGE_TEMPLATE'); }
    expect(context.designBasis.nativeImplementations.map((item: any) => item.entryId)).toEqual(['confirmed', 'approved']);
    expect(context.designBasis.referenceEntryIds).toEqual(explicit ? ['confirmed', 'approved', 'automatic'] : ['confirmed', 'approved']);
  });

  it.each(['revise_demo', 'compatible'] as const)('preserves the existing %s path without starting a design workflow', async pathKind => {
    const directory = await root(); let context: any;
    vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => { context = JSON.parse(JSON.parse(String(init.body)).messages[1].content); return upstream(); }));
    const body: DemoRequest = pathKind === 'revise_demo' ? { ...request, task: 'revise_demo', previous: ready(), changeRequest: '只调整说明字号' } : request;
    await generateDemo(pathKind === 'compatible' ? { ...model, provider: 'compatible' } : model, body, [], directory);
    expect(design).not.toHaveBeenCalled(); expect(context).not.toHaveProperty('approvedDesignPrompt');
    if (pathKind === 'revise_demo') expect(context.previousHtml).toBe(body.previous!.html);
    expect(await new SelectionHistoryStore(directory).list()).toEqual([]);
  });

  it('uses an original implementation for an unselected brief after a malformed plan', async () => {
    const directory = await root();
    design.mockRejectedValue(new ApiError('方案格式错误', 502, 'MODEL_DESIGN_PLAN_INVALID'));
    let context: any;
    vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => { context = JSON.parse(JSON.parse(String(init.body)).messages[1].content); return upstream(); }));
    const result = await generateDemo(model, request, [], directory);
    expect(result.status).toBe('ready');
    expect(result.pagePlan?.assumptions.join('')).toContain('原始需求直接制作');
    expect(context.availableCatalog).toEqual([]);
    expect(context).not.toHaveProperty('approvedDesignPrompt');
    expect(await new SelectionHistoryStore(directory).list()).toEqual([]);
  });

  it('does not start HTML generation after a substantive design review failure', async () => {
    const directory = await root(); const failure = new ApiError('设计未通过审查', 502, 'MODEL_DESIGN_REVIEW_FAILED');
    design.mockRejectedValue(failure); const fetcher = vi.fn(async () => upstream()); vi.stubGlobal('fetch', fetcher);
    await expect(generateDemo(model, request, [], directory)).rejects.toBe(failure);
    expect(fetcher).not.toHaveBeenCalled(); expect(await new SelectionHistoryStore(directory).list()).toEqual([]);
  });

  it('honors cancellation while planning and never starts HTML or success history', async () => {
    const directory = await root(); const controller = new AbortController();
    design.mockImplementation(async (_config, _request, _entries, _root, options) => { controller.abort(); expect(options?.signal?.aborted).toBe(true); return approved(); });
    const fetcher = vi.fn(async () => upstream()); vi.stubGlobal('fetch', fetcher);
    await expect(generateDemo(model, request, [], directory, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetcher).not.toHaveBeenCalled(); expect(await new SelectionHistoryStore(directory).list()).toEqual([]);
  });

  it('cancels HTML completion through the same request signal without committing history', async () => {
    const directory = await root(); const controller = new AbortController(); let htmlSignal: AbortSignal | undefined;
    vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => { htmlSignal = init.signal!; controller.abort(); return upstream(); }));
    await expect(generateDemo(model, request, [], directory, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(htmlSignal?.aborted).toBe(true); expect(await new SelectionHistoryStore(directory).list()).toEqual([]);
  });

  it.each(['invalid-html', 'clarification'] as const)('does not commit approved intent for %s HTML output', async outcome => {
    const directory = await root(); const page: DemoResult = outcome === 'clarification' ? { status: 'needs_clarification', message: '需要补充哪种结构', pagePlan: null, html: '', developerPrompt: '' } : { ...ready(), html: '<main>不完整</main>' };
    vi.stubGlobal('fetch', vi.fn(async () => upstream(page)));
    if (outcome === 'clarification') await expect(generateDemo(model, request, [], directory)).resolves.toMatchObject({ status: 'needs_clarification' });
    else await expect(generateDemo(model, request, [], directory)).rejects.toMatchObject({ code: 'MODEL_INVALID_RESPONSE' });
    expect(await new SelectionHistoryStore(directory).list()).toEqual([]);
  });

  it('keeps a usable HTML page when success history cannot be saved', async () => {
    const directory = await root(); await mkdir(path.join(directory, 'data')); await writeFile(path.join(directory, 'data/selection-history.json'), '{broken');
    vi.stubGlobal('fetch', vi.fn(async () => upstream()));
    await expect(generateDemo(model, request, [], directory)).resolves.toMatchObject({ status: 'ready' });
  });

  it('shares a fifteen-minute total deadline and starts the five-minute HTML budget after planning', async () => {
    const directory = await root(); const timeout = vi.spyOn(AbortSignal, 'timeout'); let planningSignal: AbortSignal | undefined; let htmlSignal: AbortSignal | undefined;
    design.mockImplementation(async (_config, _request, _entries, _root, options) => { planningSignal = options?.signal; expect(timeout.mock.calls.map(call => call[0])).toEqual([900000]); return approved(); });
    vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => { htmlSignal = init.signal!; return upstream(); }));
    await generateDemo(model, request, [], directory);
    expect(planningSignal).toBeInstanceOf(AbortSignal); expect(htmlSignal).toBeInstanceOf(AbortSignal);
    expect(timeout.mock.calls.map(call => call[0])).toEqual([900000, 300000, 180000]);
  });
});
