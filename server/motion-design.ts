import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { motionFamilyIds } from '../shared/motion-design';
import { motionIntensity } from '../shared/motion';
import type { DesignPromptRequest } from '../shared/types';
import { ApiError } from './core';

export const motionSignatureSchema = z.object({
  primary: z.enum(motionFamilyIds), secondary: z.array(z.enum(motionFamilyIds)).max(2),
  trigger: z.enum(['load', 'scroll', 'pointer', 'action', 'time', 'audio']),
  orchestration: z.enum(['continuous', 'staged', 'scrub', 'reactive', 'sequential']),
  layout: z.enum(['editorial', 'stage', 'split', 'grid', 'flow', 'canvas']),
});
export const motionDesignSchema = motionSignatureSchema.extend({ rationale: z.string().trim().min(1).max(400) }).strict()
  .refine(value => !value.secondary.includes(value.primary) && new Set(value.secondary).size === value.secondary.length, { message: '主辅方法不得重复' });

export const motionMethods = [
  { id: 'scroll-scenes', name: '滚动叙事', use: '过程讲解、时间推进与章节切换；自然滚动或场景进度，不固定锁屏', terms: /历史|旅|故事|活动|流程|时间|讲解/ },
  { id: 'spatial-scenes', name: '空间与拆解', use: '空间关系、结构拆装与剖切；按任务选透视、分层或三维，不固定中央球体', terms: /结构|装配|机械|分子|解剖|空间|建筑|产品/ },
  { id: 'procedural-fields', name: '生成式场与轨迹', use: '传播、波、群体与参数变化；由任务变量驱动，避免泛用粒子背景', terms: /波|物理|生态|传播|流体|粒子|干涉|生物/ },
  { id: 'diagram-paths', name: '图解与路径', use: '关系、因果、节点和顺序；描绘路径与状态联动，形态可横纵分布', terms: /关系|流程|算法|知识|结构|化学|因果|步骤/ },
  { id: 'image-compositing', name: '图像分层与揭示', use: '作品、产品、史料和视觉意象；遮罩、拼贴或层间变化', terms: /作品|诗|史料|旅游|旅行|展|产品|食谱|摄影/ },
  { id: 'kinetic-type', name: '文字节奏', use: '标题、章节与重点词；用字形和排版构成主运动，正文保持可读', terms: /诗|作品|活动|品牌|文字|故事|海报/ },
  { id: 'material-light', name: '材质与光', use: '表面、纸张、金属、局部光线；不能仅微光漂移就称高动效', terms: /材质|金属|光|产品|品牌|电商|玻璃/ },
  { id: 'state-transitions', name: '状态与布局变化', use: '比较、展开、切换与重排；运动表达内容关系并保留操作状态', terms: /比较|筛选|切换|SaaS|工具|管理|日程|看板/ },
  { id: 'audio-sync', name: '声音与节奏同步', use: '真实播放位置驱动节拍、音色与时间；无音源只能标示意', terms: /音乐|节奏|听|声音|音频|声学/ },
  { id: 'data-motion', name: '数据与时序变化', use: '参数实验、轨迹、趋势和图表；数据身份和坐标尺度稳定', terms: /统计|回归|数据|地理|轨迹|趋势|参数|实验/ },
] as const;

const explicitMotionTerms: Record<typeof motionFamilyIds[number], RegExp> = {
  'scroll-scenes': /滚动叙事|滚动分镜|scroll[- ]?story/i,
  'spatial-scenes': /三维|\b3d\b|WebGL|空间拆解|空间拆装|视差/i,
  'procedural-fields': /粒子|流体动效|生成式场|程序化轨迹/i,
  'diagram-paths': /路径动效|路径动画|图解动效|SVG描边/i,
  'image-compositing': /图像分层|图像遮罩|图片遮罩|动态图像拼贴/i,
  'kinetic-type': /文字动效|文字动画|文字节奏|逐字/i,
  'material-light': /流光|材质动效|光影动画/i,
  'state-transitions': /FLIP|布局动画|状态过渡|布局重排/i,
  'audio-sync': /音画同步|音频同步|节拍同步|声音驱动/i,
  'data-motion': /数据动效|数据动画|时序动画|图表动画/i,
};

export function selectMotionMethods(request: Pick<DesignPromptRequest, 'brief' | 'messages' | 'selections'>, history: { motionDesign?: { primary: string } }[]) {
  const userMessages = (request.messages || []).filter(message => message.role === 'user').map(message => message.content);
  const userText = [request.brief, ...userMessages].join('\n');
  const known = history.filter(record => motionFamilyIds.includes(record.motionDesign?.primary as typeof motionFamilyIds[number])).slice(0, 30);
  const latestUser = userMessages.at(-1) || request.brief;
  const hasPageBaseline = (request.messages || []).some(message => message.role === 'assistant' && message.content.startsWith('专业开发提示词')) || /现有|原有|当前|已有|上一版/.test(latestUser);
  const localEdit = /^(?:请帮我|帮我|请)?只(?:改|调整|修改)/.test(latestUser.trim()) && hasPageBaseline;
  const preservedPageStyle = /(?:保留|沿用|保持)(?:现有|原有|当前|已有|之前)?的?(?:(?:整页|整体|页面|网站|品牌)的?(?:主视觉|视觉|风格|设计|动效|动画)|主视觉|(?:现有|原有|当前)的?(?:动效|动画))/.test(latestUser);
  const still = motionIntensity(request) === 'still';
  const protectedFamilies = new Set<typeof motionFamilyIds[number]>();
  for (const clause of userText.split(/[，,。；;！？!?\n]|但是|但/)) {
    const rejected = /不要|不用|不使用|避免|取消|去掉|移除|禁止|\b(?:no|not|without|avoid)\b/i.test(clause);
    for (const method of motionMethods) if (clause.toLowerCase().includes(method.id) || clause.includes(method.name) || explicitMotionTerms[method.id].test(clause)) {
      if (rejected) protectedFamilies.delete(method.id); else protectedFamilies.add(method.id);
    }
  }
  const limit = Math.max(1, Math.floor((Math.min(known.length, 29) + 1) * 0.3));
  const recent = known.slice(0, 29);
  const methods = motionMethods.map(({ terms, ...method }) => ({ ...method, recentUses: recent.filter(record => record.motionDesign?.primary === method.id).length, relevance: terms.test(userText) ? 1 : 0 }))
    .sort((a, b) => b.relevance - a.relevance || a.recentUses - b.recentUses);
  return {
    methods, allowedPrimary: methods.filter(method => still || localEdit || preservedPageStyle || protectedFamilies.has(method.id) || method.recentUses < limit).map(method => method.id),
    policy: still ? '纯静态不受动态家族配额约束，所有运动必须关闭，不因方法选择新增动画。' : localEdit || preservedPageStyle ? '明确局部修改或沿用整页视觉风格优先，保留未指定改变的方向。' : '新项目主导家族避免集中：已知近期样本充足时上限30%，冷启动先探索不同家族；明确指定的手法只豁免对应家族，已确认辅助部位继续保留但不豁免全页。只约束设计选择，不代表实际HTML重复率，主辅选择必须与真实实施一致，不能换标签规避。',
  };
}

export async function loadMotionGuidance(ids: readonly string[], applicationRoot = process.cwd()): Promise<string> {
  const selected = [...new Set(ids)];
  try {
    if (!selected.length || selected.length > 3 || selected.some(id => !motionFamilyIds.includes(id as typeof motionFamilyIds[number]))) throw new Error('Invalid method');
    const directory = path.join(applicationRoot, 'skills/motion-design');
    const resources = await Promise.all(['SKILL.md', 'references/runtime.md', ...selected.map(id => `references/${id}.md`)].map(file => readFile(path.join(directory, file), 'utf8')));
    if (resources.some(value => !value.trim()) || resources.join('').length > 14000) throw new Error('Invalid resource');
    return resources.join('\n\n');
  } catch {
    throw new ApiError('动效方法资料缺失或无法读取，请检查部署包中的 skills/motion-design。', 503, 'MOTION_SKILL_UNAVAILABLE');
  }
}
