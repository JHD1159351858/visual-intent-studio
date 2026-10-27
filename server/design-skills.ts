import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { DesignPromptRequest } from '../shared/types';
import { ApiError } from './core';

const priority = '设计方法的使用边界：最新明确要求、已确认对象与作用部位、保留项和输出协议优先于通用方法。局部修改只调整指定范围；保留用户选择的强动效、适量动效或纯静态意图，不用通用审美偏好覆盖它。方法用于内部设计推导，不作为额外必做清单，不增加功能或模型阶段，不在最终提示词中抄写技能说明，也不代表实际页面已验收。';
const interactionTask = /输入|提问|问答|表单|搜索|检索|登录|注册|提交|上传|练习|测验|反馈|切换|导航|记录|保存|恢复|手机|移动端|触屏|键盘|交互|\b(?:input|form|search|login|upload|quiz|navigation|mobile|touch|keyboard|interactive)\b/i;

// Skills are application resources; rootDir elsewhere may be an isolated catalog/history directory.
export async function loadDesignSkill(request: Pick<DesignPromptRequest, 'brief' | 'messages' | 'selections'>, applicationRoot = process.cwd()) {
  const task = [request.brief, ...(request.messages || []).filter(message => message.role === 'user').map(message => message.content), ...request.selections.map(selection => [selection.target, selection.placement, selection.adjustments, ...(selection.preserve || [])].filter(Boolean).join(' '))].join('\n');
  const directory = path.join(applicationRoot, 'skills/frontend-design');
  const needsInteraction = interactionTask.test(task);
  try {
    const [primary, interaction, critique] = await Promise.all([
      readFile(path.join(directory, 'SKILL.md'), 'utf8'),
      needsInteraction ? readFile(path.join(directory, 'references/interaction.md'), 'utf8') : Promise.resolve(''),
      readFile(path.join(directory, 'references/review.md'), 'utf8'),
    ]);
    if (!primary.trim() || !critique.trim() || (needsInteraction && !interaction.trim())) throw new Error('Empty design skill');
    const guidance = [priority, primary, interaction].filter(Boolean).join('\n\n');
    return { planning: guidance, review: guidance + '\n\n' + critique };
  } catch {
    throw new ApiError('设计方法资料缺失或无法读取，请检查部署包中的 skills/frontend-design；输入和选择已保留。', 503, 'DESIGN_SKILL_UNAVAILABLE');
  }
}
