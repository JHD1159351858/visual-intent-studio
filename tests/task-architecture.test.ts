import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deepseekAnswer } from '../server/deepseek';
import { planDesign, reviewDesignPrompt } from '../server/design-planning';
import type { DesignPromptRequest, DesignPromptResult } from '../shared/types';

vi.mock('../server/deepseek', () => ({ deepseekAnswer: vi.fn() }));
const answer = vi.mocked(deepseekAnswer);
const config = { provider: 'deepseek' as const, baseUrl: 'https://model.example', name: 'test', apiKey: 'test-only' };
const cases = [
  { subject: '病毒学', goal: '理解病毒结构与功能的联系，能指出部位并解释其作用', action: '旋转并拆解病毒结构，识别部位', structure: '结构解剖工作区', alternative: '逐层结构卡片', workspace: '结构操作区与当前部位说明联动', interaction: '旋转、剖切、点选并辨认结构', motion: '拆解与结构变化清楚可见', support: '选择部位后展开对应说明' },
  { subject: '历史', goal: '形成有出处支持的历史解释，能说明两份史料的异同', action: '对照两份史料并整理证据', structure: '并排史料与证据整理区', alternative: '逐份史料阅读与最后汇总', workspace: '两份史料并列，证据摘录在相邻区域', interaction: '标记原文并把引文加入论证', motion: '只在证据关联变化时反馈', support: '选中证据后打开相关释义' },
  { subject: '历史', goal: '解释事件变化的先后及因果依据', action: '梳理事件先后和因果关系', structure: '分阶段时间线', alternative: '事件专题列表', workspace: '事件顺序与因果关系在时间线上组织', interaction: '选择事件并比较前后联系', motion: '阶段推进与关系展开', support: '当前事件内按需展开解释' },
  { subject: '音乐', goal: '建立节奏辨识能力，能定位并说明乐句的节奏差异', action: '听辨两个乐句的节奏差异', structure: '音轨与乐谱对照工作区', alternative: '逐句播放与答题流程', workspace: '音轨和乐谱沿同一播放位置对齐', interaction: '播放、重播、标记并提交听辨', motion: '播放位置与乐谱标记同步，答案不移动', support: '作答后就近显示对应小节的反馈' },
];
const architecture = (item = cases[0]) => ({
  learningActions: [item.action], structureCandidates: [item.structure, item.alternative], chosenStructure: item.structure,
  choiceReason: `${item.structure}能直接支持${item.action}；另一方案会增加任务切换。`,
  taskViews: [{ name: '学习任务', task: item.action, workspace: item.workspace, interaction: item.interaction, motion: item.motion, support: item.support }],
});
const plan = (item = cases[0]) => ({
  subject: item.subject, userTask: item.goal, taskArchitecture: architecture(item), concept: '以具体学习动作组织内容与视觉', composition: item.workspace,
  motionDesign: { primary: 'diagram-paths' as const, secondary: [], trigger: 'action' as const, orchestration: 'reactive' as const, layout: 'flow' as const, rationale: '按任务关系描绘与联动，正文保持稳定' }, primaryVisual: { subject: '任务需要观察或操作的内容', visibleScale: '按当前工作区确定，不占用其他任务空间', material: '清楚可信的主题表现', motion: item.motion },
  navigation: '按任务入口切换并恢复已有状态', readingArea: '原文、答案和输入稳定清楚', style: { direction: `让${item.structure}成为内容组织与视觉表达的一体化方向`, alternatives: ['采用连续的内容展开构图与克制线性反馈，减少并列关系'], palette: ['主题强调色', '清楚的阅读背景'], typography: '按内容区分标题与正文层级', composition: item.workspace, surfaces: '工作区使用实色表面与清楚分隔，视觉层次服从内容关系', imagery: `围绕${item.action}提供一致、可信的主题图形`, motion: item.motion, differentiation: '构图、图像和运动共同服务当前任务，不按学科名称套用风格' },
  assets: [], searches: [], acceptance: ['各任务拥有可用的操作空间，帮助内容与当前任务相关'],
});

beforeEach(() => answer.mockReset());
afterEach(() => vi.restoreAllMocks());

describe('learning task architecture contract', () => {
  it.each(cases)('accepts a task-derived $structure without mapping the subject to a fixed template', async item => {
    const value = plan(item); answer.mockResolvedValue(JSON.stringify(value));
    await expect(planDesign(config, { brief: item.action })).resolves.toEqual(value);
    expect(value.userTask).not.toBe(value.taskArchitecture.learningActions[0]);
    expect(answer.mock.calls[0][1]).toContain('学习/使用目标与完成判断');
  });

  it.each([
    ['missing task architecture', () => { const { taskArchitecture: _removed, ...value } = plan(); return value; }],
    ['missing workspace', () => ({ ...plan(), taskArchitecture: { ...architecture(), taskViews: [{ ...architecture().taskViews[0], workspace: undefined }] } })],
    ['uncompared chosen structure', () => ({ ...plan(), taskArchitecture: { ...architecture(), chosenStructure: '另一个未经比较的结构' } })],
    ['too many task views', () => ({ ...plan(), taskArchitecture: { ...architecture(), taskViews: Array.from({ length: 9 }, () => architecture().taskViews[0]) } })],
    ['code inside workspace', () => ({ ...plan(), taskArchitecture: { ...architecture(), taskViews: [{ ...architecture().taskViews[0], workspace: 'document.body.innerHTML = input' }] } })],
    ['fabricated verification inside support', () => ({ ...plan(), taskArchitecture: { ...architecture(), taskViews: [{ ...architecture().taskViews[0], support: '浏览器视觉检查通过。' }] } })],
  ])('rejects %s with existing bounded format correction', async (_label, value) => {
    answer.mockResolvedValue(JSON.stringify(value()));
    await expect(planDesign(config, { brief: cases[0].action })).rejects.toMatchObject({ code: 'MODEL_DESIGN_PLAN_INVALID' });
    expect(answer).toHaveBeenCalledTimes(2);
  });

  it('allows a scoped edit to retain one existing structure instead of inventing a redesign', async () => {
    const original = architecture(cases[1]);
    const value = { ...plan(cases[1]), taskArchitecture: { ...original, structureCandidates: [original.chosenStructure], choiceReason: '只修改指定标题，保留现有工作区、入口和帮助方式' }, style: { ...plan(cases[1]).style, alternatives: [], differentiation: '只改标题，保留既有构图、配色、字体、材质、图像和动效' } };
    answer.mockResolvedValue(JSON.stringify(value));
    await expect(planDesign(config, { brief: '只改史料标题，其他区域不动' })).resolves.toEqual(value);
  });

  it('supplies task workspaces and their help behavior to the existing evidence-based reviewer', async () => {
    const selectedPlan = plan(cases[1]);
    const request: DesignPromptRequest = { brief: cases[1].action, selections: [] };
    const draft: DesignPromptResult = { message: '草稿', developerPrompt: '学生并排阅读两份史料并标记证据，释义只在选中文本时展开。', referenceEntryIds: [], assumptions: [] };
    answer.mockResolvedValue(JSON.stringify({ verdict: 'pass', summary: '任务空间与需求相符，页面尚未渲染', issues: [] }));
    await reviewDesignPrompt(config, { plan: selectedPlan, request, draft, referenceDetails: [] });
    expect(JSON.parse(answer.mock.calls[0][2]).plan.taskArchitecture).toEqual(selectedPlan.taskArchitecture);
  });
});
