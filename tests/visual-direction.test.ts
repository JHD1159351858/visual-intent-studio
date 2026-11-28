import { beforeEach, describe, expect, it, vi } from 'vitest';
import { deepseekAnswer } from '../server/deepseek';
import { planDesign } from '../server/design-planning';

vi.mock('../server/deepseek', () => ({ deepseekAnswer: vi.fn() }));
const answer = vi.mocked(deepseekAnswer);
const config = { provider: 'deepseek' as const, baseUrl: 'https://model.example', name: 'test', apiKey: 'test-only' };
const style = () => ({
  direction: '明亮的编辑式实验笔记', alternatives: ['深色精密仪器界面，适合沉浸观察但会降低当前长文阅读效率'],
  palette: ['暖白纸面', '石墨正文', '钴蓝强调'], typography: '中文标题紧凑有力，正文清楚舒展，数据用等宽字体',
  composition: '不对称的页眉与宽阅读栏，局部插图穿插内容', surfaces: '平整纸面、细线与清楚的色块，控件不使用玻璃拟态',
  imagery: '剖面线稿与简明平面示意，保持结构可信', motion: '线条沿实验步骤展开，解释与输入稳定',
  differentiation: '与近期深色三维玻璃场景相比，整体明暗、文字层级、构图和媒介表现共同变化；已确认功能保留',
});
const plan = () => ({
  subject: '化学', userTask: '理解条件变化与反应现象的关系',
  taskArchitecture: { learningActions: ['调整条件并比较现象'], structureCandidates: ['实验与阅读共享工作区'], chosenStructure: '实验与阅读共享工作区', choiceReason: '观察需要保留当前条件上下文', taskViews: [{ name: '条件实验', task: '比较条件与现象', workspace: '条件控制、现象和解释就近组织', interaction: '调整条件并观察', motion: '实验状态变化明显', support: '解释按当前条件展开' }] },
  concept: '编辑式实验笔记', composition: '实验与阅读按任务组织', motionDesign: { primary: 'diagram-paths' as const, secondary: [], trigger: 'action' as const, orchestration: 'reactive' as const, layout: 'flow' as const, rationale: '按任务关系描绘与联动，正文保持稳定' }, primaryVisual: { subject: '反应示意', visibleScale: '按工作区安排', material: '可信线稿', motion: '线条随实验步骤展开' },
  navigation: '实验与笔记入口清楚', readingArea: '解释与输入稳定可读', style: style(), assets: [], searches: [], acceptance: ['整页使用同一视觉方向，实验反馈与阅读互不干扰'],
});

beforeEach(() => answer.mockReset());

describe('whole-page visual direction contract', () => {
  it('accepts an executable whole-page direction with multiple visual axes and an alternative', async () => {
    const value = plan(); answer.mockResolvedValue(JSON.stringify(value));
    await expect(planDesign(config, { brief: '化学学习助手，整页风格与之前不同' })).resolves.toEqual(value);
  });

  it.each(['direction', 'composition', 'surfaces', 'imagery', 'motion', 'differentiation'] as const)('rejects a missing %s instead of accepting palette-only styling', async field => {
    const { [field]: _removed, ...incomplete } = style();
    answer.mockResolvedValue(JSON.stringify({ ...plan(), style: incomplete }));
    await expect(planDesign(config, {})).rejects.toMatchObject({ code: 'MODEL_DESIGN_PLAN_INVALID' });
    expect(answer).toHaveBeenCalledTimes(2);
  });

  it('rejects code in image guidance under the existing safe-text contract', async () => {
    answer.mockResolvedValue(JSON.stringify({ ...plan(), style: { ...style(), imagery: 'fetch("https://example.com")' } }));
    await expect(planDesign(config, {})).rejects.toMatchObject({ code: 'MODEL_DESIGN_PLAN_INVALID' });
  });

  it('keeps a confirmed direction on a local edit without demanding alternative styles', async () => {
    const value = { ...plan(), style: { ...style(), alternatives: [], differentiation: '只改指定标题，整页已确认视觉方向保持原样' } };
    answer.mockResolvedValue(JSON.stringify(value));
    await expect(planDesign(config, { brief: '只改标题，保留已确认的风格和布局' })).resolves.toEqual(value);
  });
});
